import { describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { coversWorkerEntry } from '../../scripts/configure-cloudflare-access.mjs';
import { deployCloudflare, parseSecretNames } from '../../scripts/deploy-cloudflare.mjs';

const accountId = '1'.repeat(32);
const workerId = '2'.repeat(32);
const audience = 'a'.repeat(64);
const origin = 'https://sing-sub.team.workers.dev';
const issuer = 'https://identity.cloudflareaccess.com';
const scope = '/client/v4/accounts/' + accountId;
const workerToken = 'test-worker-token';
const accessToken = 'test-access-token';
const environment = {
  CLOUDFLARE_API_TOKEN: workerToken,
  SING_SUB_ACCESS_API_TOKEN: accessToken,
  SING_SUB_ADMIN_EMAIL: 'ADMIN@example.com',
};
const names = ['ACCESS_ISSUER', 'ACCESS_AUDIENCE', 'SUBSCRIPTION_SIGNING_SECRET'];
const loginProviders = [{ id: 'email-idp', type: 'onetimepin' }, { id: 'passkey-idp', type: 'passkeys' }];
const loginIds = loginProviders.map(provider => provider.id);
const legacyPolicy = { id: 'admin-policy', name: 'Sing Sub administrator', decision: 'allow',
  include: [{ email: { email: 'admin@example.com' } }, { email: { email: 'second@example.com' } }],
  session_duration: 'same_as_app', purpose_justification_required: true };
const destination = { type: 'worker', worker_id: workerId,
  overrides: [{ behavior: 'public', path_pattern: '/sub/*/*.json' }] };
const success = (result: unknown) => Response.json({ success: true, result });
const missing = () => Response.json({ success: false, errors: [{ code: 10007 }] }, { status: 404 });
const wrangler = (code = 0, stdout = '', stderr = '') => ({ code, stdout, stderr });
const listSecrets = (current: string[]) => wrangler(0, JSON.stringify(current.map(name => ({ name }))));

function fixture(options: { custom?: 'ok' | 'offline' | 'wrong'; precreated?: boolean; existing?: boolean; splitLogin?: boolean; overlap?: boolean; existingSecret?: boolean; conflictingApp?: boolean; forbidden?: boolean; probeFailures?: number; legacyApp?: boolean; wrongAdmin?: boolean; retryPasskey?: boolean; reusablePolicy?: boolean; shortPolicy?: boolean; organizationDuration?: string } = {}) {
  let installed = Boolean(options.existing);
  let bucketExists = installed || Boolean(options.precreated);
  const organizationDesign = { header_text: 'Existing design' };
  let organization = installed
    ? { name: 'Existing team', auth_domain: issuer, login_design: organizationDesign, session_duration: options.organizationDuration ?? '240h',
      created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-07T00:00:00Z',
      service_token_inactivity: { enabled: false, action: null, inactivity_threshold_days: null } }
    : null;
  let subdomainExists = installed;
  let app: Record<string, unknown> | undefined = options.conflictingApp
    ? { id: 'existing-app', name: 'unmanaged', type: 'self_hosted', destinations: [{ type: 'worker', worker_id: workerId }] }
    : undefined;
  let policy: unknown[] = [];
  const providers: Array<{ id: string; type: string; config?: Record<string, unknown> }> = options.legacyApp
    ? [loginProviders[0], { ...loginProviders[1], config: { login_page_auto_prompt: false } }, { id: 'other-idp', type: 'google' }] : [];
  let failPasskeyCreation = options.retryPasskey;
  let probeAttempts = 0;
  if (options.legacyApp) {
    app = { id: 'managed-app', aud: audience, name: 'Sing Sub · sing-sub', type: 'self_hosted',
      destinations: [destination], session_duration: '12h', enable_binding_cookie: true };
    policy = [options.wrongAdmin ? { ...legacyPolicy, include: [{ email: { email: 'other@example.com' } }] } : legacyPolicy];
    if (options.shortPolicy) policy = [{ ...legacyPolicy, session_duration: '6h' }];
  }
  let workerExists = installed || Boolean(options.precreated) || Boolean(options.conflictingApp);
  const calls: string[] = [];
  const uploaded: Record<string, string>[] = [];

  const request = vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const method = init?.method ?? 'GET';
    calls.push(method + ' ' + url.pathname);
    if (url.origin === origin || url.hostname === 'custom.example') {
      if (url.hostname === 'custom.example' && options.custom === 'offline') throw new Error('offline');
      if (url.pathname === '/') probeAttempts++;
      if (probeAttempts <= (options.probeFailures ?? 0)) return Response.json({});
      if (url.pathname.startsWith('/sub/')) {
        expect(new Headers(init?.headers).get('User-Agent')).toContain('sing-box');
        return Response.json({ error: { code: 'NOT_FOUND' } }, { status: 404 });
      }
      return new Response(null, { status: 302, headers: { Location: issuer + '/cdn-cgi/access/login/' + (options.splitLogin && url.pathname === '/api/bootstrap' ? 'other' : 'sing-sub') + '?aud=' + (url.hostname === 'custom.example' && options.custom === 'wrong' ? 'other' : audience) } });
    }

    const token = url.pathname.startsWith(scope + '/access/') ? accessToken : workerToken;
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer ' + token);
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    switch (url.pathname) {
      case '/client/v4/accounts':
        return success([{ id: accountId }]);
      case scope + '/workers/scripts/sing-sub/deployments':
        return success({ deployments: installed ? [{ id: 'deployment' }] : [] });
      case scope + '/workers/domains':
        return success(options.custom ? [{ hostname: 'custom.example', service: 'sing-sub', environment: 'production' }] : []);
      case scope + '/r2/buckets/sing-sub-data':
        return bucketExists ? success({ name: 'sing-sub-data' }) : missing();
      case scope + '/r2/buckets':
        expect(method).toBe('POST');
        expect(body).toEqual({ name: 'sing-sub-data' });
        bucketExists = true;
        return success(body);
      case scope + '/access/organizations':
        if (options.forbidden) return Response.json({ success: false, errors: [{ code: 10000 }] }, { status: 403 });
        if (method === 'POST') {
          expect(body.name).toBe('Sing Sub');
          expect(body.session_duration).toBe('720h');
          expect(body).not.toHaveProperty('login_design');
          organization = { ...body, auth_domain: issuer };
        }
        if (method === 'PUT') {
          return Response.json({ success: false, errors: [{ code: 12062, message: 'invalid_org_config' }] }, { status: 400 });
        }
        if (method === 'PATCH') {
          expect(body).toEqual({ session_duration: expect.any(String) });
          organization = { ...organization!, ...body };
          return success(null);
        }
        return organization ? success(organization) : Response.json({
          success: false, errors: [{ code: 1234, message: 'Access organization not initialized' }],
        }, { status: 400 });
      case scope + '/workers/subdomain':
        if (method === 'PUT') {
          expect(body.subdomain).toBe('sing-sub-' + accountId.slice(0, 12));
          subdomainExists = true;
        }
        return subdomainExists ? success({ subdomain: 'team' }) : missing();
      case scope + '/workers/workers/sing-sub':
        return workerExists ? success({ id: workerId }) : missing();
      case scope + '/workers/workers':
        expect(body).toEqual({ name: 'sing-sub' });
        workerExists = true;
        return success({ id: workerId });
      case scope + '/access/identity_providers': {
        if (method !== 'POST') return success(providers);
        const provider = loginProviders.find(item => item.type === body.type)!;
        expect(provider).toBeDefined();
        expect(body.config).toEqual(body.type === 'passkeys' ? { login_page_auto_prompt: true } : {});
        if (body.type === 'passkeys' && failPasskeyCreation) {
          failPasskeyCreation = false;
          return Response.json({ success: false }, { status: 503 });
        }
        const configured = { ...provider, config: body.config };
        providers.push(configured);
        return success(configured);
      }
      case scope + '/access/identity_providers/passkey-idp': {
        expect(method).toBe('PUT');
        expect(body.config).toMatchObject({ login_page_auto_prompt: true });
        const configured = { ...loginProviders[1], config: body.config };
        providers[providers.findIndex(provider => provider.id === configured.id)] = configured;
        return success(configured);
      }
      case scope + '/access/apps':
        if (options.overlap) return success([{ name: 'other', domain: '*.team.workers.dev/api' }]);
        if (method !== 'POST') return success(app ? [options.conflictingApp ? app : { id: app.id, name: app.name }] : []);
        expect(workerExists).toBe(true);
        expect(body.destinations).toEqual([destination]);
        expect(body.allowed_idps).toEqual(loginIds);
        expect(body.allow_authenticate_via_warp).toBe(false);
        expect(body.auto_redirect_to_identity).toBe(false);
        expect(body).toMatchObject({ session_duration: '720h', same_site_cookie_attribute: 'lax', http_only_cookie_attribute: true, enable_binding_cookie: false });
        expect(body.policies).toMatchObject([{ decision: 'allow', include: [{ email: { email: 'admin@example.com' } }] }]);
        expect(body.policies[0]).not.toHaveProperty('session_duration');
        policy = [{ ...body.policies[0], id: 'admin-policy' }];
        app = { ...body, id: 'managed-app', aud: audience };
        return success(app);
      case scope + '/access/apps/managed-app':
        if (method === 'PUT') {
          expect(body.allowed_idps).toEqual(loginIds);
          expect(body.destinations).toEqual([destination]);
          expect(body).toMatchObject({ session_duration: '12h', same_site_cookie_attribute: 'lax', http_only_cookie_attribute: true, enable_binding_cookie: true });
          expect(body.policies).toEqual([options.reusablePolicy ? { id: legacyPolicy.id } : policy[0]]);
          app = { ...app, ...body };
        }
        return success(app);
      case scope + '/access/apps/managed-app/policies':
        return success(policy);
      case scope + '/access/policies':
        return success(options.reusablePolicy ? [legacyPolicy] : []);
      case scope + '/access/apps/existing-app':
        return success(app);
      default: throw new Error('Unexpected Cloudflare API request ' + url.pathname);
    }
  });

  const run = vi.fn(async (args: string[], config?: { environment?: Record<string, string> }) => {
    expect(config?.environment).not.toHaveProperty('SING_SUB_ACCESS_API_TOKEN');
    if (args[0] === 'auth') return wrangler(0, JSON.stringify({ type: 'oauth', token: workerToken }));
    expect(config?.environment?.CLOUDFLARE_ACCOUNT_ID).toBe(accountId);
    expect(config?.environment?.CLOUDFLARE_API_TOKEN).not.toBe(accessToken);
    calls.push('wrangler ' + args.join(' '));
    if (args[0] === 'secret') return listSecrets(options.existingSecret === false ? [] : names);
    if (args[0] === 'deploy') {
      expect(app?.aud).toBe(audience);
      installed = true;
    }
    return wrangler();
  });

  return { calls, uploaded, request, run, args: {
    environment, request, run, wait: async () => undefined, generateSecret: () => 'new-subscription-secret',
    withSecretFile: async (secrets: Record<string, string>, action: (path: string) => Promise<unknown>) => {
      uploaded.push(secrets);
      return action('temporary-secrets.json');
    },
  } };
}

describe('Cloudflare deployment', () => {
  it.each([accessToken, 'expired', 'revoked', undefined])('skips setup on ordinary updates with %s', async token => {
    const f = fixture({ existing: true, legacyApp: true });
    const result = await deployCloudflare({ ...f.args, environment: { ...environment,
      SING_SUB_ACCESS_API_TOKEN: token, SING_SUB_ADMIN_EMAIL: token ? 'invalid' : undefined } });
    expect(result).toEqual({ configuredAccess: false });
    expect(f.calls.some(call => call.includes('/access/'))).toBe(false);
    expect(f.calls.at(-1)).toBe('wrangler deploy');
    expect(f.uploaded).toEqual([]);
    expect(() => parseSecretNames('{}')).toThrow('invalid Worker secret list');
  });

  it('stops an upgrade when the Worker secret list cannot be read', async () => {
    const f = fixture({ existing: true });
    f.run.mockResolvedValueOnce(wrangler(1));
    await expect(deployCloudflare(f.args)).rejects.toThrow('Unable to inspect Worker secrets');
    expect(f.run).toHaveBeenCalledOnce();
    expect(f.calls.every(call => call.startsWith('GET ') && !call.includes('/access/'))).toBe(true);
  });

  it('detects domain and route overrides before changing providers', async () => {
    const origins = ['https://app.example.com'];
    for (const domain of ['app.example.com', '*.example.com/api', 'app.example.com/api/*']) {
      expect(coversWorkerEntry({ destinations: [{ type: 'public', uri: domain }] }, origins)).toBe(true);
    }
    for (const domain of ['other.example.com', 'app.example.com/unrelated']) {
      expect(coversWorkerEntry({ domain }, origins)).toBe(false);
    }
    const f = fixture({ overlap: true });
    await expect(deployCloudflare(f.args)).rejects.toThrow('covers a Worker entry');
    expect(f.calls.some(call => call.includes('identity_providers') || call.startsWith('wrangler deploy'))).toBe(false);
  });

  it('checks both entrances and reuses platform resources', async () => {
    const f = fixture({ custom: 'ok', precreated: true });
    expect(await deployCloudflare(f.args)).toMatchObject({ createdBucket: false });
    expect(f.calls.filter(call => call === 'GET /api/bootstrap')).toHaveLength(2);
    expect(f.calls).not.toContain('POST ' + scope + '/workers/workers');
  });

  it.each(['offline', 'wrong'] as const)('rejects a custom entrance when %s', async custom => {
    await expect(deployCloudflare(fixture({ custom }).args)).rejects.toThrow('verification failed for https://custom.example');
  });

  it('rejects divergent login targets within one team', async () => {
    await expect(deployCloudflare(fixture({ splitLogin: true }).args)).rejects.toThrow('/api/bootstrap');
  });

  it('bootstraps a new account, installs Access before publishing and reuses it on retry', async () => {
    const f = fixture();
    expect(await deployCloudflare(f.args)).toEqual({ configuredAccess: true, createdBucket: true, origin });
    expect(f.uploaded[0]).toEqual({ ACCESS_ISSUER: issuer, ACCESS_AUDIENCE: audience,
      SUBSCRIPTION_SIGNING_SECRET: 'new-subscription-secret' });
    expect(f.calls.indexOf('POST ' + scope + '/access/apps')).toBeLessThan(
      f.calls.indexOf('wrangler deploy --secrets-file temporary-secrets.json'));
    expect(f.calls).toContain('GET /sub/s2.AAAAAAAAAAAAAAAAAAAAAA/deployment-probe.json');
    expect(await deployCloudflare(f.args)).toEqual({ configuredAccess: false });
    expect(f.calls.filter(call => call === 'POST ' + scope + '/access/apps')).toHaveLength(1);
    expect(f.calls.filter(call => call === 'POST ' + scope + '/access/organizations')).toHaveLength(1);
    expect(f.calls.filter(call => call === 'POST ' + scope + '/access/identity_providers')).toHaveLength(2);
    expect(f.uploaded).toHaveLength(1);
    expect(f.run.mock.calls.every(([, config]) => config?.environment?.CLOUDFLARE_API_TOKEN === workerToken)).toBe(true);
  });

  it('reuses Wrangler authentication when the deployment token is not set in the environment', async () => {
    const f = fixture({ existing: true, legacyApp: true });
    await expect(deployCloudflare({ ...f.args, environment: {
      CLOUDFLARE_ACCOUNT_ID: accountId, SING_SUB_ADMIN_EMAIL: environment.SING_SUB_ADMIN_EMAIL,
      SING_SUB_ACCESS_API_TOKEN: accessToken,
    } })).resolves.toMatchObject({ configuredAccess: false });
    expect(f.run.mock.calls[0][0]).toEqual(['auth', 'token', '--json']);
    expect(f.run.mock.calls.at(-1)?.[1]?.environment?.CLOUDFLARE_API_TOKEN).toBeUndefined();
  });

  it('requires the dedicated Access token before making changes', async () => {
    const f = fixture();
    await expect(deployCloudflare({ ...f.args, environment: {
      CLOUDFLARE_API_TOKEN: workerToken, SING_SUB_ADMIN_EMAIL: environment.SING_SUB_ADMIN_EMAIL,
    } })).rejects.toThrow('SING_SUB_ACCESS_API_TOKEN');
    expect(f.calls.every(call => call.startsWith('GET '))).toBe(true);
    expect(f.run).not.toHaveBeenCalled();
  });

  it.each([false, true])('upgrades in place and reuses both providers (reusable policy: %s)', async (reusablePolicy) => {
    const f = fixture({ existing: true, legacyApp: true, reusablePolicy });
    const args = { ...f.args, environment: { ...environment, SING_SUB_RECONFIGURE_ACCESS: '1' } };
    await deployCloudflare(args);
    await deployCloudflare(args);
    expect(f.calls.filter(call => call === 'PUT ' + scope + '/access/apps/managed-app')).toHaveLength(1);
    expect(f.calls.filter(call => call === 'PUT ' + scope + '/access/identity_providers/passkey-idp')).toHaveLength(1);
    expect(f.calls).not.toContain('POST ' + scope + '/access/identity_providers');
    expect(f.calls).not.toContain('POST ' + scope + '/access/apps');
    expect(f.calls.filter(call => call.endsWith('/access/organizations') && !call.startsWith('GET '))).toEqual([]);
    expect(f.uploaded).toEqual(Array(2).fill({ ACCESS_ISSUER: issuer, ACCESS_AUDIENCE: audience }));
  });

  it('keeps shared organization and shorter policy durations', async () => {
    const f = fixture({ existing: true, legacyApp: true, organizationDuration: '24h0m0s', shortPolicy: true });
    await deployCloudflare({ ...f.args, environment: { ...environment, SING_SUB_RECONFIGURE_ACCESS: '1' } });
    expect(f.calls.filter(call => call.endsWith('/access/organizations'))).toEqual(['GET ' + scope + '/access/organizations']);
    expect(f.calls).toContain('PUT ' + scope + '/access/apps/managed-app');
  });

  it('stops before publishing if permissions or an existing Access app need attention', async () => {
    for (const options of [{ forbidden: true }, { conflictingApp: true }, { legacyApp: true, wrongAdmin: true }]) {
      const f = fixture(options);
      await expect(deployCloudflare(f.args)).rejects.toThrow(/(403|conflicts|administrator policy differs)/);
      expect(f.calls.some(call => call.startsWith('wrangler deploy'))).toBe(false);
      expect(f.calls).not.toContain('POST ' + scope + '/access/identity_providers');
    }
    const f = fixture({ existing: true, existingSecret: false });
    await expect(deployCloudflare(f.args)).rejects.toThrow('Restore it before upgrading');
    expect(f.run).toHaveBeenCalledTimes(1);
  });

  it('reuses the email provider when setup stops before creating Passkeys', async () => {
    const f = fixture({ retryPasskey: true });
    await expect(deployCloudflare(f.args)).rejects.toThrow('503');
    expect(f.calls).not.toContain('POST ' + scope + '/access/apps');
    await expect(deployCloudflare(f.args)).resolves.toMatchObject({ configuredAccess: true });
    const types = f.request.mock.calls.filter(([url, init]) =>
      url.endsWith('/access/identity_providers') && init?.method === 'POST')
      .map(([, init]) => JSON.parse(String(init?.body)).type);
    expect(types).toEqual(['onetimepin', 'passkeys', 'passkeys']);
  });

  it('resumes a first installation interrupted after provisioning but before publishing', async () => {
    const f = fixture();
    await expect(deployCloudflare({ ...f.args, run: async (...args: Parameters<typeof f.run>) => {
      if (args[0][0] === 'deploy') throw new Error('Deployment interrupted');
      return f.run(...args);
    } })).rejects.toThrow('Deployment interrupted');
    expect(f.calls).not.toContain('GET /api/bootstrap');

    await expect(deployCloudflare(f.args)).resolves.toMatchObject({ configuredAccess: true, createdBucket: false });
    for (const creation of ['POST ' + scope + '/access/apps', 'POST ' + scope + '/access/organizations',
      'POST ' + scope + '/workers/workers', 'PUT ' + scope + '/workers/subdomain', 'POST ' + scope + '/r2/buckets']) {
      expect(f.calls.filter(call => call === creation)).toHaveLength(1);
    }
  });

  it('waits for Access propagation beyond the original six attempts', async () => {
    const f = fixture({ probeFailures: 6 });
    await expect(deployCloudflare(f.args)).resolves.toMatchObject({ configuredAccess: true });
    expect(f.calls.filter(call => call === 'GET /api/bootstrap')).toHaveLength(7);
    expect(f.calls.filter(call => call.startsWith('wrangler deploy '))).toHaveLength(1);
  });

  it('reports the failing routes rather than accepting a public management route', async () => {
    const f = fixture({ probeFailures: Infinity });
    await expect(deployCloudflare(f.args)).rejects.toThrow(/Access verification failed.*\/api\/bootstrap: HTTP 200.*\/sub\/\*\/\*\.json: HTTP 200/);
    expect(f.calls.filter(call => call === 'GET /api/bootstrap')).toHaveLength(13);
  });

  it('removes the private temporary bindings file after deploying', async () => {
    const f = fixture();
    let temporaryPath = '';
    await deployCloudflare({ ...f.args, withSecretFile: undefined, run: async (args: string[], config: Parameters<typeof f.run>[1]) => {
      if (args[0] === 'deploy') {
        temporaryPath = args[2];
        expect(existsSync(temporaryPath)).toBe(true);
        await expect(readFile(temporaryPath, 'utf8')).resolves.toContain('SUBSCRIPTION_SIGNING_SECRET');
      }
      return f.run(args, config);
    } });
    expect(temporaryPath).not.toBe('');
    expect(existsSync(temporaryPath)).toBe(false);
  });
});
