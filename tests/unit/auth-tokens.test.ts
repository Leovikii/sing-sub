import { describe, expect, it } from 'vitest';
import { WebCryptoAuthTokenService } from '../../worker/infrastructure/security/web-crypto-auth-token-service';

const secret = 'subscription-secret-with-at-least-32-bytes';

describe('WebCryptoAuthTokenService', () => {
  it('roundtrips a subscription token and enforces token version', async () => {
    const service = new WebCryptoAuthTokenService(secret);
    const claims = { workspaceId: 'workspace-1', tokenVersion: 2, purpose: 'subscription' as const };
    const token = await service.issueSubscription(claims);

    expect(token).toMatch(/^s2\.[a-zA-Z0-9_-]{22}$/);
    expect(token).toHaveLength(25);
    await expect(service.verifySubscription(token, claims)).resolves.toEqual(claims);
    await expect(service.verifySubscription(token, { ...claims, tokenVersion: 3 })).resolves.toBeNull();
    await expect(service.issueSubscription(claims)).resolves.toBe(token);
    await expect(service.issueSubscription({ ...claims, workspaceId: 'workspace-2' })).resolves.not.toBe(token);
    const tampered = `${token.slice(0, -1)}${token.endsWith('a') ? 'b' : 'a'}`;
    await expect(service.verifySubscription(tampered, claims)).resolves.toBeNull();
  });

  it('rejects malformed tokens without throwing', async () => {
    const service = new WebCryptoAuthTokenService(secret);

    await expect(service.verifySubscription('v1.bad.signature', {
      workspaceId: 'workspace-1', tokenVersion: 1, purpose: 'subscription',
    })).resolves.toBeNull();
  });

  it('requires at least 32 bytes of secret material', () => {
    expect(() => new WebCryptoAuthTokenService('short'))
      .toThrow('at least 32 bytes');
  });
});
