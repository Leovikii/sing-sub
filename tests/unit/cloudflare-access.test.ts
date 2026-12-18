import { afterEach, describe, expect, it, vi } from 'vitest';
import { accessAssertion, accessBindings, accessJwk, stubAccessKeys } from '../fakes/cloudflare-access';
import { cloudflareAccessFailure } from '../../worker/infrastructure/security/cloudflare-access';
import { requireAccess } from '../../worker/http/authenticate';
import type { Env } from '../../worker/types';

afterEach(() => vi.unstubAllGlobals());

describe('Cloudflare Access assertion', () => {
  const check = (token?: string) => cloudflareAccessFailure(new Request('https://example.test/api/bootstrap', {
    headers: token ? { 'Cf-Access-Jwt-Assertion': token } : {},
  }), accessBindings.ACCESS_ISSUER, accessBindings.ACCESS_AUDIENCE);

  it('requires a Cloudflare application token with a matching issuer, audience, lifetime and signature', async () => {
    const fetchKeys = stubAccessKeys();
    const valid = await accessAssertion();
    expect(await check(valid)).toBeNull();
    expect(fetchKeys).toHaveBeenCalledWith(
      `${accessBindings.ACCESS_ISSUER}/cdn-cgi/access/certs`,
      expect.objectContaining({ redirect: 'manual' }),
    );
    expect(await check()).toBe('ACCESS_ASSERTION_MISSING');
    expect(await check(await accessAssertion({ iss: 'https://another.cloudflareaccess.com' }))).toBe('ACCESS_ISSUER_MISMATCH');
    expect(await check(await accessAssertion({ aud: ['different-application'] }))).toBe('ACCESS_AUDIENCE_MISMATCH');
    expect(await check(await accessAssertion({ type: 'org' }))).toBe('ACCESS_ASSERTION_INVALID');
    expect(await check(await accessAssertion({ exp: 1 }))).toBe('ACCESS_ASSERTION_TIME_INVALID');
    expect(await check(await accessAssertion({ exp: Math.floor(Date.now() / 1000) }))).toBe('ACCESS_ASSERTION_TIME_INVALID');
    expect(await check(await accessAssertion({ nbf: Math.floor(Date.now() / 1000) + 59 }))).toBeNull();
    expect(await check(await accessAssertion({ nbf: Math.floor(Date.now() / 1000) + 600 }))).toBe('ACCESS_ASSERTION_TIME_INVALID');
    const parts = valid.split('.');
    parts[2] = `${parts[2][0] === 'A' ? 'B' : 'A'}${parts[2].slice(1)}`;
    expect(await check(parts.join('.'))).toBe('ACCESS_SIGNATURE_INVALID');
  });

  it('rejects a redirected Access signing keys response', async () => {
    const issuer = 'https://redirect-test.cloudflareaccess.com';
    const fetchKeys = vi.fn(async () => new Response(null, {
      status: 302,
      headers: { Location: 'https://example.test/certs' },
    }));
    vi.stubGlobal('fetch', fetchKeys);
    const assertion = await accessAssertion({ iss: issuer });
    const request = new Request('https://example.test/api/bootstrap', {
      headers: { 'Cf-Access-Jwt-Assertion': assertion },
    });
    expect(await cloudflareAccessFailure(request, issuer, accessBindings.ACCESS_AUDIENCE)).toBe('ACCESS_KEYS_UNAVAILABLE');
    const denied = await requireAccess(request, { ...accessBindings, ACCESS_ISSUER: issuer } as Env);
    expect(denied?.status).toBe(503);
    expect(await denied?.json()).toMatchObject({ error: { code: 'SERVICE_UNAVAILABLE' } });
    expect(fetchKeys).toHaveBeenCalledTimes(1);
  });

  it('refreshes keys for a rotated kid, limits refresh attempts and keeps valid cached keys during an outage', async () => {
    const issuer = 'https://rotation-test.cloudflareaccess.com';
    const checkKey = async (kid: string) => {
      const token = await accessAssertion({ iss: issuer }, kid);
      const request = new Request('https://example.test/api/bootstrap', { headers: { 'Cf-Access-Jwt-Assertion': token } });
      return cloudflareAccessFailure(request, issuer, accessBindings.ACCESS_AUDIENCE);
    };
    const fetchKeys = vi.fn()
      .mockResolvedValueOnce(Response.json({ keys: [await accessJwk()] }))
      .mockResolvedValueOnce(Response.json({ keys: [await accessJwk('rotated')] }))
      .mockRejectedValueOnce(new Error('Network unavailable'));
    vi.stubGlobal('fetch', fetchKeys);
    const clock = vi.spyOn(Date, 'now');
    try {
      expect(await checkKey('test-key')).toBeNull();
      expect(await checkKey('rotated')).toBeNull();
      expect(await checkKey('unexpected')).toBe('ACCESS_SIGNING_KEY_UNKNOWN');
      expect(fetchKeys).toHaveBeenCalledTimes(2);
      clock.mockReturnValue(Date.now() + 6_000);
      expect(await checkKey('unexpected')).toBe('ACCESS_KEYS_UNAVAILABLE');
      expect(await checkKey('rotated')).toBeNull();
      expect(await checkKey('unexpected')).toBe('ACCESS_KEYS_UNAVAILABLE');
      expect(fetchKeys).toHaveBeenCalledTimes(3);
    } finally {
      clock.mockRestore();
    }
  });

  it('isolates cold fetches and stops accepting a removed key after 60 seconds', async () => {
    const issuer = 'https://cold-keys.cloudflareaccess.com';
    const token = await accessAssertion({ iss: issuer, exp: Math.floor(Date.now() / 1000) + 3600 });
    const verify = () => cloudflareAccessFailure(new Request('https://example.test/api/bootstrap', {
      headers: { 'Cf-Access-Jwt-Assertion': token },
    }), issuer, accessBindings.ACCESS_AUDIENCE);
    let keys = [await accessJwk()];
    const fetch = vi.fn(async () => Response.json({ keys }));
    vi.stubGlobal('fetch', fetch);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    try {
      expect(await Promise.all([verify(), verify(), verify()])).toEqual([null, null, null]);
      expect(fetch).toHaveBeenCalledTimes(3);
      keys = [await accessJwk('new-key')];
      clock.mockReturnValue(Date.now() + 59_000);
      expect(await verify()).toBeNull();
      expect(fetch).toHaveBeenCalledTimes(3);
      clock.mockReturnValue(Date.now() + 1001);
      expect(await verify()).toBe('ACCESS_SIGNING_KEY_UNKNOWN');
      expect(fetch).toHaveBeenCalledTimes(4);
    } finally { clock.mockRestore(); }
  });

  it('limits concurrent forced JWKS refreshes and still verifies cached keys', async () => {
    const issuer = 'https://concurrent-test.cloudflareaccess.com';
    const original = await accessAssertion({ iss: issuer });
    const rotated = await accessAssertion({ iss: issuer }, 'rotated');
    const keys = await accessJwk('rotated');
    const started = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<Response>();
    const fetchKeys = vi.fn()
      .mockResolvedValueOnce(Response.json({ keys: [await accessJwk()] }))
      .mockImplementationOnce(() => { started.resolve(); return pending.promise; });
    vi.stubGlobal('fetch', fetchKeys);
    const verify = (token: string) => cloudflareAccessFailure(new Request('https://example.test/api/bootstrap', {
      headers: { 'Cf-Access-Jwt-Assertion': token },
    }), issuer, accessBindings.ACCESS_AUDIENCE);
    expect(await verify(original)).toBeNull();
    const first = verify(rotated);
    await started.promise;
    try {
      expect(await verify(original)).toBeNull();
      expect(await verify(rotated)).toBe('ACCESS_KEYS_UNAVAILABLE');
      expect(fetchKeys).toHaveBeenCalledTimes(2);
    } finally {
      pending.resolve(Response.json({ keys: [keys] }));
    }
    expect(await first).toBeNull();
    expect(await verify(rotated)).toBeNull();
    expect(fetchKeys).toHaveBeenCalledTimes(2);
  });

  it('validates the browser cookie when Access does not forward the assertion header', async () => {
    stubAccessKeys();
    const valid = await accessAssertion();
    const checkHeaders = (headers: HeadersInit) => cloudflareAccessFailure(
      new Request('https://example.test/api/bootstrap', { headers }),
      accessBindings.ACCESS_ISSUER, accessBindings.ACCESS_AUDIENCE,
    );
    const cookie = `theme=dark; CF_Authorization=${valid}`;
    expect(await checkHeaders({ Cookie: cookie })).toBeNull();
    expect(await checkHeaders({ Cookie: `CF_Authorization=${await accessAssertion({ aud: ['other'] })}` })).toBe('ACCESS_AUDIENCE_MISMATCH');
    expect(await checkHeaders({ Cookie: `CF_Authorization=${await accessAssertion({ exp: 1 })}` })).toBe('ACCESS_ASSERTION_TIME_INVALID');
    expect(await checkHeaders({ Cookie: `CF_Authorization=invalid; ${cookie}` })).toBeNull();
    expect(await checkHeaders({ Cookie: `${'CF_Authorization=invalid; '.repeat(4)}${cookie}` })).toBe('ACCESS_ASSERTION_INVALID');
    expect(await checkHeaders({ Cookie: cookie, 'Cf-Access-Jwt-Assertion': 'invalid' })).toBe('ACCESS_ASSERTION_INVALID');
  });
});
