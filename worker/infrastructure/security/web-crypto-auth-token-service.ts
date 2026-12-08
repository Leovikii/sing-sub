import type {
  AuthTokenService,
  SubscriptionTokenClaims,
} from '../../application/ports/auth-token-service';
import { SUBSCRIPTION_TOKEN_PATTERN } from '../../application/ports/auth-token-service';

const SUBSCRIPTION_TOKEN_VERSION = 's2';
const SUBSCRIPTION_TOKEN_TAG_BYTES = 16;
const SUBSCRIPTION_TOKEN_DOMAIN = 'sing-sub:subscription-token:v2';
const MINIMUM_SECRET_BYTES = 32;
const SAFE_WORKSPACE_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const encoder = new TextEncoder();
let cachedKey: { secret: string; key: CryptoKey } | undefined;

async function subscriptionKey(secret: string, bytes: Uint8Array): Promise<CryptoKey> {
  if (cachedKey?.secret === secret) return cachedKey.key;
  const key = await crypto.subtle.importKey('raw', bytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  cachedKey = { secret, key };
  return key;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(value: string): Uint8Array | null {
  if (!/^[a-zA-Z0-9_-]+$/.test(value)) return null;
  const padding = (4 - value.length % 4) % 4;
  try {
    const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(padding));
    return Uint8Array.from(binary, character => character.charCodeAt(0));
  } catch {
    return null;
  }
}

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  let difference = 0;
  for (let index = 0; index < left.byteLength; index += 1) {
    difference |= left[index] ^ right[index];
  }
  return difference === 0;
}

function isExactObject(value: unknown, keys: string[]): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const actual = Object.keys(value as Record<string, unknown>).sort();
  return actual.length === keys.length && actual.every((key, index) => key === [...keys].sort()[index]);
}

function parseSubscriptionClaims(value: unknown): SubscriptionTokenClaims | null {
  if (!isExactObject(value, ['purpose', 'tokenVersion', 'workspaceId'])) return null;
  const { workspaceId, tokenVersion, purpose } = value;
  if (typeof workspaceId !== 'string' || !SAFE_WORKSPACE_ID.test(workspaceId) ||
      !Number.isSafeInteger(tokenVersion) || (tokenVersion as number) < 0 ||
      purpose !== 'subscription') return null;
  return { workspaceId, tokenVersion: tokenVersion as number, purpose };
}

export class WebCryptoAuthTokenService implements AuthTokenService {
  private readonly subscriptionKey: Promise<CryptoKey>;

  constructor(secret: string) {
    const bytes = encoder.encode(secret);
    if (bytes.byteLength < MINIMUM_SECRET_BYTES) throw new Error('Subscription HMAC secret must contain at least 32 bytes');
    this.subscriptionKey = subscriptionKey(secret, bytes);
  }
  issueSubscription(claims: SubscriptionTokenClaims): Promise<string> {
    const parsed = parseSubscriptionClaims(claims);
    if (!parsed) throw new Error('Invalid subscription token claims');
    return this.issueShortSubscriptionToken(parsed);
  }

  async verifySubscription(
    token: string,
    expected: SubscriptionTokenClaims,
  ): Promise<SubscriptionTokenClaims | null> {
    const claims = parseSubscriptionClaims(expected);
    const match = SUBSCRIPTION_TOKEN_PATTERN.exec(token);
    if (!claims || !match) return null;
    const actual = fromBase64Url(match[1]);
    if (!actual || actual.byteLength !== SUBSCRIPTION_TOKEN_TAG_BYTES) return null;
    const expectedToken = await this.subscriptionTag(claims);
    return equalBytes(actual, expectedToken) ? claims : null;
  }

  private async issueShortSubscriptionToken(claims: SubscriptionTokenClaims): Promise<string> {
    return `${SUBSCRIPTION_TOKEN_VERSION}.${toBase64Url(await this.subscriptionTag(claims))}`;
  }

  private async subscriptionTag(claims: SubscriptionTokenClaims): Promise<Uint8Array> {
    const message = [
      SUBSCRIPTION_TOKEN_DOMAIN,
      claims.workspaceId,
      claims.tokenVersion,
      claims.purpose,
    ].join(':');
    const signature = await crypto.subtle.sign(
      'HMAC',
      await this.subscriptionKey,
      encoder.encode(message),
    );
    return new Uint8Array(signature).slice(0, SUBSCRIPTION_TOKEN_TAG_BYTES);
  }
}
