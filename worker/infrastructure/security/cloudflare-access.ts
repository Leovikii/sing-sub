import { z } from 'zod';
import { parseStrictJson } from '../../lib/strict-json';

const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
const keyCache = new Map<string, { expires: number; keys: Map<string, CryptoKey> }>();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });
const encoder = new TextEncoder();
const headerSchema = z.object({ alg: z.literal('RS256'), kid: z.string().min(1), crit: z.never().optional() });
const claimsSchema = z.object({
  type: z.literal('app'), iss: z.string(), aud: z.array(z.string()), exp: z.int().positive(),
  nbf: z.int().nonnegative().optional(),
});
const keySchema = z.object({
  kty: z.literal('RSA'), kid: z.string().min(1), n: z.string().min(1), e: z.string().min(1),
  alg: z.literal('RS256').optional(), use: z.literal('sig').optional(),
});

function decode(value: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('Invalid base64url');
  return Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), byte => byte.charCodeAt(0));
}

async function fetchKeys(issuer: string): Promise<Map<string, CryptoKey>> {
  // workerd supports manual redirects, and the status check below rejects them.
  const response = await fetch(`${issuer}/cdn-cgi/access/certs`, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error('Access keys unavailable');
  const { keys } = z.object({ keys: z.array(z.unknown()).max(16) }).parse(await response.json());
  const imported = new Map<string, CryptoKey>();
  for (const value of keys) {
    const parsed = keySchema.safeParse(value);
    if (!parsed.success) continue;
    const { kid, kty, n, e } = parsed.data;
    if (imported.has(kid)) throw new Error('Duplicate Access key identifier');
    imported.set(kid, await crypto.subtle.importKey('jwk', { kty, n, e }, algorithm, false, ['verify']));
  }
  return imported;
}

async function verificationKeys(issuer: string): Promise<Map<string, CryptoKey>> {
  const now = Date.now();
  const cached = keyCache.get(issuer);
  if (cached && cached.expires > now) return cached.keys;
  try {
    const keys = await fetchKeys(issuer);
    keyCache.set(issuer, { expires: now + 60_000, keys });
    return keys;
  } catch {
    const keys = new Map<string, CryptoKey>();
    const latest = keyCache.get(issuer);
    if (!latest || latest.expires <= now) {
      keyCache.set(issuer, { expires: now + 5000, keys });
    }
    return keys;
  }
}

function accessCookie(request: Request): string | undefined {
  const prefix = 'CF_Authorization=';
  const matches = request.headers.get('Cookie')?.split(';').map(cookie => cookie.trim())
    .filter(cookie => cookie.startsWith(prefix));
  if (matches?.length === 1) return matches[0].slice(prefix.length);
}

export async function cloudflareAccessFailure(request: Request, issuer?: string, audience?: string): Promise<string | null> {
  if (!issuer || !/^https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.cloudflareaccess\.com$/.test(issuer) ||
      !audience || !/^[a-f0-9]{64}$/.test(audience)) return 'ACCESS_BINDINGS_INVALID';
  const token = request.headers.get('Cf-Access-Jwt-Assertion') ?? accessCookie(request);
  if (!token) return 'ACCESS_ASSERTION_MISSING';
  if (token.length > 16_384) return 'ACCESS_ASSERTION_INVALID';
  const parts = token.split('.');
  if (parts.length !== 3) return 'ACCESS_ASSERTION_INVALID';
  try {
    const [header, payload, signature] = parts;
    const { kid } = headerSchema.parse(parseStrictJson(decoder.decode(decode(header))));
    const claims = claimsSchema.parse(parseStrictJson(decoder.decode(decode(payload))));
    const now = Math.floor(Date.now() / 1000);
    if (claims.iss !== issuer) return 'ACCESS_ISSUER_MISMATCH';
    if (!claims.aud.includes(audience)) return 'ACCESS_AUDIENCE_MISMATCH';
    if (claims.exp <= now || (claims.nbf !== undefined && claims.nbf > now)) return 'ACCESS_ASSERTION_TIME_INVALID';
    const keys = await verificationKeys(issuer);
    if (keys.size === 0) return 'ACCESS_KEYS_UNAVAILABLE';
    const key = keys.get(kid);
    if (!key) return 'ACCESS_SIGNING_KEY_UNKNOWN';
    const valid = await crypto.subtle.verify(algorithm, key, decode(signature), encoder.encode(`${header}.${payload}`));
    return valid ? null : 'ACCESS_SIGNATURE_INVALID';
  } catch {
    return 'ACCESS_ASSERTION_INVALID';
  }
}
