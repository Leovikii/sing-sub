import { vi } from 'vitest';

export const accessBindings = { ACCESS_ISSUER: 'https://test-team.cloudflareaccess.com', ACCESS_AUDIENCE: 'a'.repeat(64) };
const endpoint = `${accessBindings.ACCESS_ISSUER}/cdn-cgi/access/certs`;
const keyPair = crypto.subtle.generateKey({
  name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256',
}, true, ['sign', 'verify']);

export async function accessAssertion(overrides: Record<string, unknown> = {}, kid = 'test-key'): Promise<string> {
  const { privateKey } = await keyPair;
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid })).toString('base64url');
  const claims = Buffer.from(JSON.stringify({ type: 'app', iss: accessBindings.ACCESS_ISSUER,
    aud: [accessBindings.ACCESS_AUDIENCE], exp: Math.floor(Date.now() / 1000) + 120, ...overrides })).toString('base64url');
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, Buffer.from(`${header}.${claims}`));
  return `${header}.${claims}.${Buffer.from(signature).toString('base64url')}`;
}

export async function accessJwk(kid = 'test-key') {
  const jwk = await crypto.subtle.exportKey('jwk', (await keyPair).publicKey);
  return { ...jwk, kid, alg: 'RS256', use: 'sig' };
}

export function stubAccessKeys(otherFetch: typeof fetch = globalThis.fetch) {
  const fetchKeys = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) !== endpoint) return otherFetch(input, init);
    return Response.json({ keys: [await accessJwk()] });
  });
  vi.stubGlobal('fetch', fetchKeys);
  return fetchKeys;
}
