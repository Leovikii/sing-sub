import { z } from 'zod';
import { parseStrictJson } from '../../../shared/strict-json';

const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
const keyCache = new Map<string, {
  expires: number;
  keys?: Map<string, CryptoKey>;
  retryAt: number;
  refreshing?: boolean;
  failed?: boolean;
}>();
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

async function verificationKey(issuer: string, kid: string): Promise<CryptoKey | 'ACCESS_KEYS_UNAVAILABLE' | 'ACCESS_SIGNING_KEY_UNKNOWN'> {
  let cache = keyCache.get(issuer);
  if (!cache) {
    cache = { expires: 0, retryAt: 0 };
    keyCache.set(issuer, cache);
  }
  const entry = cache;
  const currentKey = () => entry.expires > Date.now() ? entry.keys?.get(kid) : undefined;
  const cached = currentKey();
  if (cached) return cached;
  // Fetch I/O belongs to the current Worker request.
  if (entry.refreshing) return 'ACCESS_KEYS_UNAVAILABLE';
  if (Date.now() >= entry.retryAt) {
    const forced = entry.expires > Date.now();
    if (forced) entry.refreshing = true;
    try {
      const keys = await fetchKeys(issuer);
      if (keys.size === 0) throw new Error('No usable Access keys');
      if (forced || entry.expires <= Date.now()) {
        entry.keys = keys;
        entry.expires = Date.now() + 60_000;
        entry.retryAt = 0;
        entry.failed = false;
      }
    } catch {
      if (forced || entry.expires <= Date.now()) entry.failed = true;
    } finally {
      if (forced || entry.failed) entry.retryAt = Date.now() + 5_000;
      if (forced) entry.refreshing = false;
    }
  }
  return currentKey() ?? (entry.failed ? 'ACCESS_KEYS_UNAVAILABLE' : 'ACCESS_SIGNING_KEY_UNKNOWN');
}

function accessCookies(request: Request): string[] {
  const prefix = 'CF_Authorization=';
  return (request.headers.get('Cookie') ?? '').split(';').map(cookie => cookie.trim())
    .filter(cookie => cookie.startsWith(prefix)).slice(0, 4).map(cookie => cookie.slice(prefix.length));
}

async function assertionFailure(token: string, issuer: string, audience: string): Promise<string | null> {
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
    if (claims.exp <= now || (claims.nbf !== undefined && claims.nbf > now + 60)) return 'ACCESS_ASSERTION_TIME_INVALID';
    const key = await verificationKey(issuer, kid);
    if (typeof key === 'string') return key;
    const valid = await crypto.subtle.verify(algorithm, key, decode(signature), encoder.encode(`${header}.${payload}`));
    if (!valid) return 'ACCESS_SIGNATURE_INVALID';
    return claims.exp <= Math.floor(Date.now() / 1000) ? 'ACCESS_ASSERTION_TIME_INVALID' : null;
  } catch {
    return 'ACCESS_ASSERTION_INVALID';
  }
}

export async function cloudflareAccessFailure(request: Request, issuer?: string, audience?: string): Promise<string | null> {
  if (!issuer || !/^https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.cloudflareaccess\.com$/.test(issuer) ||
      !audience || !/^[a-f0-9]{64}$/.test(audience)) return 'ACCESS_BINDINGS_INVALID';
  const assertion = request.headers.get('Cf-Access-Jwt-Assertion');
  if (assertion !== null) return assertionFailure(assertion, issuer, audience);
  let failure: string | undefined;
  for (const token of accessCookies(request)) {
    const reason = await assertionFailure(token, issuer, audience);
    if (!reason) return null;
    if (!failure || reason === 'ACCESS_KEYS_UNAVAILABLE') failure = reason;
  }
  return failure ?? 'ACCESS_ASSERTION_MISSING';
}
