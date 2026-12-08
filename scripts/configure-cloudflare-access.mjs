const API = 'https://api.cloudflare.com/client/v4';
const PAGE_SIZE = 50;
export const SUBSCRIPTION_PATH = '/sub/*/*.json';
const SING_SUB_LOGIN_DESIGN = {
  header_text: 'Sing Sub',
  background_color: '#181825',
  text_color: '#cdd6f4',
  // The logo must be reachable before Access authenticates the visitor.
  logo_path: 'https://raw.githubusercontent.com/Leovikii/sing-sub/f244b5b4a6b16660ceb94ed1d958aefd2a58d50d/public/favicon.svg',
};
const LOGIN_PROVIDERS = [
  { name: 'One-time PIN', type: 'onetimepin', config: {} },
  { name: 'Passkeys', type: 'passkeys', config: { login_page_auto_prompt: true } },
];
const APPLICATION_SETTINGS = [
  'domain', 'allow_iframe', 'app_launcher_visible', 'cors_headers', 'custom_deny_message',
  'custom_deny_url', 'custom_non_identity_deny_url', 'custom_pages', 'eager_redirect_cookie_setting',
  'enable_binding_cookie',
  'http_only_cookie_attribute', 'logo_url', 'mfa_config', 'oauth_configuration', 'options_preflight_bypass',
  'path_cookie_attribute', 'read_service_tokens_from_header', 'same_site_cookie_attribute',
  'scim_config', 'service_auth_401_redirect', 'session_duration', 'skip_interstitial', 'tags',
  'use_clientless_isolation_app_launcher_url',
];
const POLICY_SETTINGS = [
  'id', 'name', 'decision', 'include', 'exclude', 'require', 'precedence', 'session_duration',
  'approval_groups', 'approval_required', 'connection_rules', 'mfa_config', 'isolation_required',
  'purpose_justification_prompt', 'purpose_justification_required',
];

function selectFields(record, keys) {
  return Object.fromEntries(keys.filter(key => record[key] !== undefined && record[key] !== null)
    .map(key => [key, record[key]]));
}

function durationSeconds(value) {
  const match = typeof value === 'string' && /^(?=\d)(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(value);
  if (!match) return NaN;
  const [, hours = 0, minutes = 0, seconds = 0] = match;
  return Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds);
}

export function accessSessionDurations(environment) {
  function read(key, fallback) {
    const duration = environment[key]?.trim() || fallback;
    const seconds = durationSeconds(duration);
    if (!(seconds >= 900 && seconds <= 720 * 3600)) throw new Error(`${key} must be between 15m and 720h`);
    return duration;
  }
  return {
    application: read('SING_SUB_ACCESS_SESSION_DURATION', '24h'),
    organization: read('SING_SUB_ACCESS_GLOBAL_SESSION_DURATION', '168h'),
  };
}

export function cloudflareApi(token, request) {
  /** @param {string} path @param {{method?: string, body?: unknown, missing?: boolean}} [options] */
  return async (path, { method = 'GET', body, missing = false } = {}) => {
    const response = await request(`${API}${path}`, {
      method, redirect: 'error', signal: AbortSignal.timeout(15_000),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const envelope = await response.json().catch(() => null);
    const errorCodes = Array.isArray(envelope?.errors) ? envelope.errors.map(error => error.code).filter(Number.isInteger) : [];
    const uninitializedOrganization = response.status === 400 && method === 'GET' &&
      /^\/accounts\/[^/]+\/access\/organizations$/.test(path) &&
      Array.isArray(envelope?.errors) && envelope.errors.some(error =>
        /(?:organization|team).*(?:not (?:found|configured|initialized|set up|exist)|does not exist)/i.test(error.message));
    if (missing && (response.status === 404 ||
        uninitializedOrganization ||
        (/^\/accounts\/[^/]+\/r2\/buckets\//.test(path) && errorCodes.includes(10006)) ||
        (/^\/accounts\/[^/]+\/workers\//.test(path) && errorCodes.some(code => code === 10007 || code === 10090)))) return null;
    if (!response.ok || envelope?.success !== true) {
      const codes = errorCodes.join(', ');
      throw new Error(`Cloudflare API ${method} ${path.split('?')[0]} failed (${response.status}${codes ? `, ${codes}` : ''})`);
    }
    return envelope;
  };
}

async function* list(api, path) {
  const separator = path.includes('?') ? '&' : '?';
  for (let page = 1; page <= 1000; page++) {
    const { result, result_info: info } = await api(`${path}${separator}page=${page}&per_page=${PAGE_SIZE}`);
    if (!Array.isArray(result)) throw new Error(`Invalid Cloudflare list response for ${path}`);
    yield* result;
    if (typeof info?.total_pages === 'number' ? page >= info.total_pages : result.length < PAGE_SIZE) return;
  }
  throw new Error(`Cloudflare list exceeded the page limit for ${path.split('?')[0]}`);
}

export async function readAccountId(api, configuredId) {
  if (configuredId) {
    if (!/^[a-f0-9]{32}$/i.test(configuredId)) throw new Error('Invalid CLOUDFLARE_ACCOUNT_ID');
    return configuredId;
  }
  const ids = [];
  for await (const account of list(api, '/accounts')) {
    ids.push(account.id);
    if (ids.length > 1) break;
  }
  if (ids.length === 1 && /^[a-f0-9]{32}$/i.test(ids[0])) return ids[0];
  throw new Error('Set CLOUDFLARE_ACCOUNT_ID to select the deployment account');
}

export async function prepareAccessOrganization(api, accountId, sessionDuration = '168h') {
  const organizationPath = `/accounts/${accountId}/access/organizations`;
  const getOrganization = () => api(organizationPath, { missing: true });
  let organization = await getOrganization();
  if (!organization) {
    try {
      organization = await api(organizationPath, {
        method: 'POST',
        body: { name: 'Sing Sub', session_duration: sessionDuration, login_design: SING_SUB_LOGIN_DESIGN },
      });
    } catch (error) {
      organization = await getOrganization();
      if (!organization) throw error;
    }
  }
  const authDomain = organization.result?.auth_domain;
  if (typeof authDomain !== 'string' || !/^(?:https:\/\/)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.cloudflareaccess\.com$/.test(authDomain)) {
    throw new Error('Cloudflare did not return a Zero Trust team domain');
  }
  const currentDuration = organization.result.session_duration;
  if (currentDuration && !Number.isFinite(durationSeconds(currentDuration))) {
    throw new Error('Cloudflare returned an unknown Zero Trust organization session duration');
  }
  if (!currentDuration || durationSeconds(currentDuration) < durationSeconds(sessionDuration)) {
    const body = { ...organization.result, session_duration: sessionDuration };
    delete body.created_at;
    delete body.updated_at;
    const { result } = await api(organizationPath, { method: 'PUT', body });
    if (!(durationSeconds(result?.session_duration) >= durationSeconds(sessionDuration))) {
      throw new Error('Cloudflare did not return the expected Zero Trust organization session duration');
    }
  }
  return authDomain.startsWith('https://') ? authDomain : `https://${authDomain}`;
}

export async function prepareWorkerSubdomain(api, accountId, preferredSubdomain) {
  const subdomainPath = `/accounts/${accountId}/workers/subdomain`;
  let subdomain = (await api(subdomainPath, { missing: true }))?.result?.subdomain;
  if (!subdomain) {
    const requested = preferredSubdomain || `sing-sub-${accountId.slice(0, 12).toLowerCase()}`;
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(requested)) throw new Error('Invalid SING_SUB_WORKERS_SUBDOMAIN');
    try {
      subdomain = (await api(subdomainPath, { method: 'PUT', body: { subdomain: requested } })).result?.subdomain;
    } catch (error) {
      subdomain = (await api(subdomainPath, { missing: true }))?.result?.subdomain;
      if (!subdomain) throw error;
    }
  }
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(subdomain)) throw new Error('Cloudflare did not return a workers.dev subdomain');
  return subdomain;
}

export async function workerCustomOrigins(api, accountId, name) {
  const domains = [];
  const path = `/accounts/${accountId}/workers/domains?service=${encodeURIComponent(name)}&enabled=true`;
  for await (const domain of list(api, path)) domains.push(domain);
  return domains.filter(domain => domain.service === name && (!domain.environment || domain.environment === 'production'))
    .map(domain => {
      if (typeof domain.hostname !== 'string' || !/^[a-z0-9][a-z0-9.-]*[a-z0-9]$/i.test(domain.hostname)) {
        throw new Error('Invalid Worker custom domain');
      }
      return `https://${domain.hostname}`;
    });
}

export async function ensureWorker(api, accountId, name) {
  const collection = `/accounts/${accountId}/workers/workers`;
  const get = () => api(`${collection}/${encodeURIComponent(name)}`, { missing: true });
  let worker = await get();
  if (!worker) {
    try {
      worker = await api(collection, { method: 'POST', body: { name } });
    } catch (error) {
      worker = await get();
      if (!worker) throw error;
    }
  }
  const id = worker.result?.id;
  if (typeof id !== 'string' || !id) throw new Error('Cloudflare did not return a Worker ID');
  return id;
}

export async function hasDeployment(api, accountId, name) {
  const envelope = await api(`/accounts/${accountId}/workers/scripts/${encodeURIComponent(name)}/deployments`, { missing: true });
  if (!envelope) return false;
  if (!Array.isArray(envelope.result?.deployments)) throw new Error('Invalid Worker deployments response');
  return envelope.result.deployments.length > 0;
}

async function configureLoginProviders(api, accountId, currentIds = []) {
  const path = `/accounts/${accountId}/access/identity_providers`;
  /** @type {Map<string, Array<{id: string, type: string, name?: string, config?: Record<string, unknown>}>>} */
  const candidates = new Map(LOGIN_PROVIDERS.map(provider => [provider.type, []]));
  for await (const provider of list(api, path)) candidates.get(provider.type)?.push(provider);

  const existing = LOGIN_PROVIDERS.map(({ type, name }) => {
    const matches = candidates.get(type) ?? [];
    if (matches.length < 2) return matches[0];
    const linked = matches.filter(provider => currentIds.includes(provider.id));
    if (linked.length === 1) return linked[0];
    throw new Error(`Multiple ${name} providers found; select the intended provider on the Sing-Sub Access application`);
  });

  const ids = [];
  for (const [index, configuration] of LOGIN_PROVIDERS.entries()) {
    let provider = existing[index];
    if (!provider) {
      try {
        provider = (await api(path, { method: 'POST', body: configuration })).result;
      } catch (error) {
        const matches = [];
        for await (const item of list(api, path)) if (item.type === configuration.type) matches.push(item);
        if (matches.length !== 1) throw error;
        [provider] = matches;
      }
    }
    if (provider?.type !== configuration.type || typeof provider.id !== 'string' || !provider.id) {
      throw new Error(`Cloudflare did not return an ID for ${configuration.name}`);
    }
    if (configuration.type === 'passkeys' && provider.config?.login_page_auto_prompt !== true) {
      const updated = (await api(`${path}/${encodeURIComponent(provider.id)}`, {
        method: 'PUT',
        body: { ...configuration, name: provider.name ?? configuration.name, config: { ...provider.config, ...configuration.config } },
      })).result;
      if (updated?.id !== provider.id || updated.type !== 'passkeys' || updated.config?.login_page_auto_prompt !== true) {
        throw new Error('Cloudflare did not enable the Passkeys login prompt');
      }
    }
    ids.push(provider.id);
  }
  return ids;
}

function matchesWorkerApplication(app, name, workerId) {
  const target = app?.destinations?.[0];
  const route = target?.overrides?.[0];
  return app?.name === name && app.type === 'self_hosted' && app.destinations?.length === 1 &&
    target?.type === 'worker' && target.worker_id === workerId && target.overrides?.length === 1 &&
    route?.path_pattern === SUBSCRIPTION_PATH && route.behavior === 'public';
}

async function readAdministratorPolicy(api, path, email, sessionDuration) {
  const policies = [];
  for await (const policy of list(api, `${path}/policies`)) policies.push(policy);
  const [policy] = policies;
  if (policies.length !== 1 || typeof policy.id !== 'string' || !policy.id ||
      policy.decision !== 'allow' || !Array.isArray(policy.include) || !policy.include.every(rule => rule && Object.keys(rule).length === 1 &&
        typeof rule.email?.email === 'string') ||
      !policy.include.some(rule => rule.email.email.toLowerCase() === email) || policy.exclude?.length || policy.require?.length) {
    throw new Error('Existing Access administrator policy differs; review it in Zero Trust');
  }
  if (policy.session_duration && !['inherit', 'same_as_app'].includes(policy.session_duration) &&
      !(durationSeconds(policy.session_duration) >= durationSeconds(sessionDuration))) {
    throw new Error('Existing Access administrator policy overrides the application session with a shorter duration; review it in Zero Trust');
  }
  return policy;
}

export async function configureWorkerAccess(api, accountId, workerId, name, email, sessionDuration = '24h') {
  const path = `/accounts/${accountId}/access/apps`;
  const appName = `Sing Sub · ${name}`;
  const destination = { type: 'worker', worker_id: workerId, overrides: [{ behavior: 'public', path_pattern: SUBSCRIPTION_PATH }] };
  const policy = { name: 'Sing Sub administrator', decision: 'allow', include: [{ email: { email } }] };
  const matching = [];
  for await (const app of list(api, path)) {
    if (app.name === appName || app.destinations?.some(target => target.worker_id === workerId && target.type === 'worker')) matching.push(app);
  }
  if (matching.length > 1) throw new Error('Multiple Access applications match this Worker');
  const indexedApp = matching[0];
  if (indexedApp && (typeof indexedApp.id !== 'string' || !indexedApp.id)) {
    throw new Error('Existing Access application conflicts with the Sing Sub policy; review it in Zero Trust');
  }
  const appPath = indexedApp ? `${path}/${encodeURIComponent(indexedApp.id)}` : path;
  const current = indexedApp ? (await api(appPath)).result : null;
  const hasAudience = app => typeof app?.aud === 'string' && /^[a-f0-9]{64}$/.test(app.aud);
  if (indexedApp && (!matchesWorkerApplication(current, appName, workerId) ||
      current.id !== indexedApp.id || !hasAudience(current))) {
    throw new Error('Existing Access application conflicts with the Sing Sub policy; review it in Zero Trust');
  }

  const existingPolicy = current ? await readAdministratorPolicy(api, appPath, email, sessionDuration) : null;
  const currentIds = Array.isArray(current?.allowed_idps) ? current.allowed_idps : [];
  const allowedIdps = await configureLoginProviders(api, accountId, currentIds);
  const bindingCookie = current?.enable_binding_cookie === true;
  const hasExpectedSettings = app => Array.isArray(app?.allowed_idps) && app.allowed_idps.length === allowedIdps.length &&
    allowedIdps.every(id => app.allowed_idps.includes(id)) &&
    app.allow_authenticate_via_warp === false && app.auto_redirect_to_identity !== true &&
    durationSeconds(app.session_duration) === durationSeconds(sessionDuration) &&
    app.same_site_cookie_attribute?.toLowerCase() === 'lax' && app.http_only_cookie_attribute === true &&
    (app.enable_binding_cookie === true) === bindingCookie;

  let app = current;
  if (!hasExpectedSettings(app)) {
    /** @type {Record<string, unknown>} */
    let policyBody = policy;
    if (existingPolicy) {
      policyBody = selectFields(existingPolicy, POLICY_SETTINGS);
      for await (const reusable of list(api, `/accounts/${accountId}/access/policies`)) {
        if (reusable.id !== existingPolicy.id) continue;
        policyBody = { id: reusable.id, precedence: existingPolicy.precedence };
        break;
      }
    }
    const body = {
      ...(current ? selectFields(current, APPLICATION_SETTINGS) : {}),
      name: appName, type: 'self_hosted', destinations: [destination],
      allowed_idps: allowedIdps, allow_authenticate_via_warp: false, auto_redirect_to_identity: false,
      session_duration: sessionDuration, same_site_cookie_attribute: 'lax', http_only_cookie_attribute: true,
      ...(current ? {} : { enable_binding_cookie: false }),
      policies: [policyBody],
    };
    const result = (await api(appPath, { method: current ? 'PUT' : 'POST', body })).result;
    if (typeof result?.id !== 'string' || !result.id || (current && result.id !== current.id)) {
      throw new Error('Cloudflare did not return the expected Access application ID');
    }
    const resultPath = `${path}/${encodeURIComponent(result.id)}`;
    app = (await api(resultPath)).result;
    if (app?.id !== result.id) throw new Error('Cloudflare did not return the expected Access application ID');
    const verifiedPolicy = await readAdministratorPolicy(api, resultPath, email, sessionDuration);
    if (existingPolicy?.id && verifiedPolicy.id !== existingPolicy.id) throw new Error('Cloudflare changed the existing Access policy ID');
  }
  if (!matchesWorkerApplication(app, appName, workerId) || !hasExpectedSettings(app) ||
      !hasAudience(app) || (current && app.aud !== current.aud)) {
    throw new Error('Cloudflare did not return the expected Access application configuration');
  }
  return app.aud;
}

export async function verifyPublicAccess(origin, issuer, request, wait) {
  const attempts = 13;
  let failure = '';
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const probe = (path, subscription = false) => request(`${origin}${path}`, {
        redirect: 'manual', signal: AbortSignal.timeout(5000),
        headers: subscription ? { 'User-Agent': 'sing-box/sing-sub-deployment-check' } : {
          Accept: 'text/html', 'User-Agent': 'Mozilla/5.0 (compatible; Sing-Sub deployment check)',
        },
      });
      const [page, asset, api, sub] = await Promise.all([
        probe('/'), probe('/favicon.svg'), probe('/api/bootstrap'), probe('/sub/s2.AAAAAAAAAAAAAAAAAAAAAA/deployment-probe.json', true),
      ]);
      const accessRedirect = response => {
        const location = response.headers.get('Location');
        if (response.status < 300 || response.status >= 400 || !location) return false;
        const target = new URL(location, origin);
        return target.origin === issuer &&
          /^\/cdn-cgi\/access\/login(?:\/|$)/.test(target.pathname);
      };
      const checks = [
        ['/', page, accessRedirect(page)],
        ['/favicon.svg', asset, accessRedirect(asset)],
        ['/api/bootstrap', api, accessRedirect(api)],
        [SUBSCRIPTION_PATH, sub, sub.status === 404 && (await sub.json().catch(() => null))?.error?.code === 'NOT_FOUND'],
      ];
      const failed = checks.filter(([, , passed]) => !passed);
      if (failed.length === 0) return;
      failure = failed.map(([path, response]) => `${path}: HTTP ${response.status}`).join(', ');
    } catch {
      failure = 'probe request or redirect could not be read';
    }
    if (attempt + 1 < attempts) await wait(5000);
  }
  throw new Error(`Access verification failed for ${origin} after ${attempts} attempts (${failure})`);
}
