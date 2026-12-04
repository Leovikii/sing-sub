import { describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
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
  include: [{ email: { email: 'admin@example.com' } }], session_duration: '6h', purpose_justification_required: true };
const destination = { type: 'worker', worker_id: workerId,
  overrides: [{ behavior: 'public', path_pattern: '/sub/*/*.json' }] };
const success = (result: unknown) => Response.json({ success: true, result });
const missing = () => Response.json({ success: false, errors: [{ code: 10007 }] }, { status: 404 });
const wrangler = (code = 0, stdout = '', stderr = '') => ({ code, stdout, stderr });
const listSecrets = (current: string[]) => wrangler(0, JSON.stringify(current.map(name => ({ name }))));

function fixture(options: { existing?: boolean; existingSecret?: boolean; conflictingApp?: boolean; forbidden?: boolean; probeFailures?: number; legacyApp?: boolean; wrongAdmin?: boolean; retryPasskey?: boolean; reusablePolicy?: boolean } = {}) {
  let installed = Boolean(options.existing);
  let bucketExists = installed;
  let organizationExists = installed;
  let subdomainExists = installed;
  let app: Record<string, unknown> | undefined = options.conflictingApp
    ? { id: 'existing-app', name: 'unmanaged', type: 'self_hosted', destinations: [{ type: 'worker', worker_id: workerId }] }
    : undefined;
  let policy: unknown[] = [];
  const providers = options.legacyApp ? [...loginProviders, { id: 'other-idp', type: 'google' }] : [];
  let failPasskeyCreation = options.retryPasskey;
  let probeAttempts = 0;
  if (options.legacyApp) {
    app = { id: 'managed-app', aud: audience, name: 'Sing Sub · sing-sub', type: 'self_hosted',
      destinations: [destination], session_duration: '12h' };
    policy = [options.wrongAdmin ? { ...legacyPolicy, include: [{ email: { email: 'other@example.com' } }] } : legacyPolicy];
  }
  let workerExists = installed || Boolean(options.conflictingApp);
  const calls: string[] = [];
  const uploaded: Record<string, string>[] = [];

  const request = vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const method = init?.method ?? 'GET';
    calls.push(method + ' ' + url.pathname);
    if (url.origin === origin) {
      if (url.pathname === '/') probeAttempts++;
      if (probeAttempts <= (options.probeFailures ?? 0)) return Response.json({});
      if (url.pathname.startsWith('/sub/')) {
        expect(new Headers(init?.headers).get('User-Agent')).toContain('sing-box');
        return Response.json({ error: { code: 'NOT_FOUND' } }, { status: 404 });
      }
      return new Response(null, { status: 302, headers: { Location: issuer + '/cdn-cgi/access/login/sing-sub' } });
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
        return success([]);
      case scope + '/access/organizations':
        if (options.forbidden) return Response.json({ success: false, errors: [{ code: 10000 }] }, { status: 403 });
        if (method === 'POST') {
          expect(body.login_design).toEqual({
            header_text: 'Sing Sub', background_color: '#181825', text_color: '#cdd6f4',
            logo_path: expect.stringMatching(/^https:\/\/raw\.githubusercontent\.com\/Leovikii\/sing-sub\/[a-f0-9]{40}\/public\/favicon\.svg$/),
          });
          organizationExists = true;
        }
        return organizationExists ? success({ auth_domain: issuer }) : missing();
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
        expect(body.config).toEqual(body.type === 'passkeys' ? { login_page_auto_prompt: false } : {});
        if (body.type === 'passkeys' && failPasskeyCreation) {
          failPasskeyCreation = false;
          return Response.json({ success: false }, { status: 503 });
        }
        providers.push(provider);
        return success(provider);
      }
      case scope + '/access/apps':
        if (method !== 'POST') return success(app ? [options.conflictingApp ? app : { id: app.id, name: app.name }] : []);
        expect(workerExists).toBe(true);
        expect(body.destinations).toEqual([destination]);
        expect(body.allowed_idps).toEqual(loginIds);
        expect(body.allow_authenticate_via_warp).toBe(false);
        expect(body.auto_redirect_to_identity).toBe(false);
        expect(body.policies).toMatchObject([{ decision: 'allow', include: [{ email: { email: 'admin@example.com' } }] }]);
        policy = [{ ...body.policies[0], id: 'admin-policy' }];
        app = { ...body, id: 'managed-app', aud: audience };
        return success(app);
      case scope + '/access/apps/managed-app':
        if (method === 'PUT') {
          expect(body.allowed_idps).toEqual(loginIds);
          expect(body.destinations).toEqual([destination]);
          expect(body.session_duration).toBe('12h');
          expect(body.policies).toEqual([options.reusablePolicy ? { id: legacyPolicy.id } : legacyPolicy]);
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
    if (args[0] === 'r2' && args[2] === 'info' && !bucketExists) return wrangler(1, '', '[code: 10006]');
    if (args[0] === 'r2' && args[2] === 'create') bucketExists = true;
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
  it('uses the preconfigured bindings for ordinary Workers Builds updates', async () => {
    const run = vi.fn(async (args: string[]) => args[0] === 'secret' ? listSecrets(names) : wrangler());
    const request = vi.fn();
    expect(await deployCloudflare({ run, request, environment: {} })).toEqual({ configuredAccess: false });
    expect(run.mock.calls.map(([args]) => args)).toEqual([['secret', 'list', '--format', 'json'], ['deploy']]);
    expect(request).not.toHaveBeenCalled();

    await expect(deployCloudflare({ run: async () => listSecrets(['SUBSCRIPTION_SIGNING_SECRET']), environment: {} }))
      .rejects.toThrow('Install Access first');
    expect(() => parseSecretNames('{}')).toThrow('invalid Worker secret list');
  });

  it('bootstraps a new account, installs Access before publishing and reuses it on retry', async () => {
    const f = fixture();
    expect(await deployCloudflare(f.args)).toEqual({ configuredAccess: true, createdBucket: true, origin });
    expect(f.uploaded[0]).toEqual({ ACCESS_ISSUER: issuer, ACCESS_AUDIENCE: audience,
      SUBSCRIPTION_SIGNING_SECRET: 'new-subscription-secret' });
    expect(f.calls.indexOf('POST ' + scope + '/access/apps')).toBeLessThan(
      f.calls.indexOf('wrangler deploy --secrets-file temporary-secrets.json'));
    expect(f.calls).toContain('GET /sub/s2.AAAAAAAAAAAAAAAAAAAAAA/deployment-probe.json');
    expect(await deployCloudflare(f.args)).toEqual({ configuredAccess: true, createdBucket: false, origin });
    expect(f.calls.filter(call => call === 'POST ' + scope + '/access/apps')).toHaveLength(1);
    expect(f.calls.filter(call => call === 'POST ' + scope + '/access/organizations')).toHaveLength(1);
    expect(f.calls.filter(call => call === 'POST ' + scope + '/access/identity_providers')).toHaveLength(2);
    expect(f.uploaded[1]).toEqual({ ACCESS_ISSUER: issuer, ACCESS_AUDIENCE: audience });
    expect(f.run.mock.calls.every(([, config]) => config?.environment?.CLOUDFLARE_API_TOKEN === workerToken)).toBe(true);
  });

  it('reuses Wrangler authentication when the deployment token is not set in the environment', async () => {
    const f = fixture({ existing: true, legacyApp: true });
    await expect(deployCloudflare({ ...f.args, environment: {
      CLOUDFLARE_ACCOUNT_ID: accountId, SING_SUB_ADMIN_EMAIL: environment.SING_SUB_ADMIN_EMAIL,
      SING_SUB_ACCESS_API_TOKEN: accessToken,
    } })).resolves.toMatchObject({ configuredAccess: true });
    expect(f.run.mock.calls[0][0]).toEqual(['auth', 'token', '--json']);
    expect(f.run.mock.calls.at(-1)?.[1]?.environment?.CLOUDFLARE_API_TOKEN).toBeUndefined();
  });

  it('requires the dedicated Access token before making changes', async () => {
    const f = fixture();
    await expect(deployCloudflare({ ...f.args, environment: {
      CLOUDFLARE_API_TOKEN: workerToken, SING_SUB_ADMIN_EMAIL: environment.SING_SUB_ADMIN_EMAIL,
    } })).rejects.toThrow('SING_SUB_ACCESS_API_TOKEN');
    expect(f.request).not.toHaveBeenCalled();
    expect(f.run).not.toHaveBeenCalled();
  });

  it.each([false, true])('upgrades in place and reuses both providers (reusable policy: %s)', async (reusablePolicy) => {
    const f = fixture({ existing: true, legacyApp: true, reusablePolicy });
    await deployCloudflare(f.args);
    await deployCloudflare(f.args);
    expect(f.calls.filter(call => call === 'PUT ' + scope + '/access/apps/managed-app')).toHaveLength(1);
    expect(f.calls).not.toContain('POST ' + scope + '/access/identity_providers');
    expect(f.calls).not.toContain('POST ' + scope + '/access/apps');
    expect(f.calls.filter(call => call.endsWith('/access/organizations') && !call.startsWith('GET '))).toEqual([]);
    expect(f.uploaded).toEqual(Array(2).fill({ ACCESS_ISSUER: issuer, ACCESS_AUDIENCE: audience }));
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
      'POST ' + scope + '/workers/workers', 'PUT ' + scope + '/workers/subdomain', 'wrangler r2 bucket create sing-sub-data']) {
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
