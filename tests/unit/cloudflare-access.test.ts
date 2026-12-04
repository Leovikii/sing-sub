import { afterEach, describe, expect, it, vi } from 'vitest';
import { accessAssertion, accessBindings, stubAccessKeys } from '../fakes/cloudflare-access';
import { verifyCloudflareAccess } from '../../worker/infrastructure/security/cloudflare-access';

afterEach(() => vi.unstubAllGlobals());

describe('Cloudflare Access assertion', () => {
  const check = (token?: string) => verifyCloudflareAccess(new Request('https://example.test/api/bootstrap', {
    headers: token ? { 'Cf-Access-Jwt-Assertion': token } : {},
  }), accessBindings.ACCESS_ISSUER, accessBindings.ACCESS_AUDIENCE);

  it('requires a Cloudflare application token with a matching issuer, audience, lifetime and signature', async () => {
    stubAccessKeys();
    const valid = await accessAssertion();
    expect(await check(valid)).toBe(true);
    expect(await check()).toBe(false);
    expect(await check(await accessAssertion({ iss: 'https://another.cloudflareaccess.com' }))).toBe(false);
    expect(await check(await accessAssertion({ aud: ['different-application'] }))).toBe(false);
    expect(await check(await accessAssertion({ type: 'org' }))).toBe(false);
    expect(await check(await accessAssertion({ exp: 1 }))).toBe(false);
    expect(await check(await accessAssertion({ nbf: Math.floor(Date.now() / 1000) + 600 }))).toBe(false);
    const parts = valid.split('.');
    parts[2] = `${parts[2][0] === 'A' ? 'B' : 'A'}${parts[2].slice(1)}`;
    expect(await check(parts.join('.'))).toBe(false);
  });
});
