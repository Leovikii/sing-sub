import { afterEach, describe, expect, it, vi } from 'vitest';
import { accessAssertion, accessBindings, stubAccessKeys } from '../fakes/cloudflare-access';
import { cloudflareAccessFailure } from '../../worker/infrastructure/security/cloudflare-access';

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
    expect(fetchKeys).toHaveBeenCalledTimes(1);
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
    expect(await checkHeaders({ Cookie: `${cookie}; CF_Authorization=${valid}` })).toBe('ACCESS_ASSERTION_MISSING');
    expect(await checkHeaders({ Cookie: cookie, 'Cf-Access-Jwt-Assertion': 'invalid' })).toBe('ACCESS_ASSERTION_INVALID');
  });
});
