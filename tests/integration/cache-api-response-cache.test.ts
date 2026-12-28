import { describe, expect, it, vi } from 'vitest';
import type { RevisionedCacheIdentity } from '../../worker/application/ports/response-cache';
import {
  CacheApiResponseCache,
  revisionedCacheRequest,
} from '../../worker/infrastructure/cache/cache-api-response-cache';
import { R2WorkspaceStore } from '../../worker/infrastructure/r2/r2-workspace-store';
import { r2ObjectKeys } from '../../worker/infrastructure/r2/r2-object-keys';
import { WebCryptoAuthTokenService } from '../../worker/infrastructure/security/web-crypto-auth-token-service';
import worker from '../../worker/index';
import type { Env } from '../../worker/types';
import { InMemoryCacheApi } from '../fakes/in-memory-cache-api';
import { InMemoryR2Bucket } from '../fakes/in-memory-r2-bucket';

const identity: RevisionedCacheIdentity = {
  workspaceId: 'workspace-1',
  revision: 'revision-1',
  entityId: 'profile-1',
};

describe('CacheApiResponseCache', () => {
  it('roundtrips a response payload through the Cache API boundary', async () => {
    const cache = new CacheApiResponseCache(new InMemoryCacheApi());
    const payload = {
      body: new TextEncoder().encode('{"outbounds":[]}'),
      contentType: 'application/json; charset=utf-8',
    };

    await cache.put(identity, payload, 300);

    await expect(cache.get(identity)).resolves.toEqual(payload);
  });

  it('uses workspace revision in the cache key instead of explicit invalidation', async () => {
    const cache = new CacheApiResponseCache(new InMemoryCacheApi());
    await cache.put(identity, { body: new Uint8Array([1]), contentType: 'application/json' }, 300);

    await expect(cache.get({ ...identity, revision: 'revision-2' })).resolves.toBeNull();
    await expect(cache.get(identity)).resolves.toMatchObject({ body: new Uint8Array([1]) });
  });

  it('allows the full 128-character profile name in a separately versioned cache key', async () => {
    const cache = new CacheApiResponseCache(new InMemoryCacheApi());
    const versioned = { ...identity, version: 4, entityId: 'x'.repeat(128) };
    const payload = { body: new Uint8Array([1]), contentType: 'application/json' };
    await cache.put(versioned, payload, 86400);
    await expect(cache.get(versioned)).resolves.toEqual(payload);
    await expect(cache.get({ ...versioned, version: 1 })).resolves.toBeNull();
  });

  it('treats eviction as a cache miss', async () => {
    const api = new InMemoryCacheApi();
    const cache = new CacheApiResponseCache(api);
    await cache.put(identity, { body: new Uint8Array([1]), contentType: 'application/json' }, 300);
    api.evictAll();

    await expect(cache.get(identity)).resolves.toBeNull();
  });

  it('rejects unsafe identities and unbounded TTL values', async () => {
    const cache = new CacheApiResponseCache(new InMemoryCacheApi());

    expect(() => revisionedCacheRequest({ ...identity, workspaceId: '../other' }))
      .toThrow('Invalid cache workspace ID');
    await expect(cache.put(identity, { body: new Uint8Array(), contentType: 'application/json' }, 0))
      .rejects.toThrow('Invalid cache entry');
    await expect(cache.put(identity, { body: new Uint8Array(), contentType: 'application/json' }, 86401))
      .rejects.toThrow('Invalid cache entry');
  });

  it('serves cached subscription responses without reading the full R2 revision snapshot', async () => {
    const bucket = new InMemoryR2Bucket();
    const secret = 'test-secret-for-subscription-cache-hit-check';
    const workspaceId = 'primary';
    const revisionId = 'rev-cache-hit';
    const store = new R2WorkspaceStore(bucket);
    await store.create({
      workspaceId,
      snapshot: {
        schemaVersion: 6,
        workspaceId,
        revisionId,
        previousRevisionId: null,
        createdAt: '2026-12-28T00:00:00.000Z',
        settings: { tokenVersion: 1 },
        profiles: [{
          name: 'home', templateUrl: 'sing-sub/templates/base.json', nodesPaths: [], rules: [], inboundRules: [], order: 0,
        }],
        assets: {
          nodes: {},
          templates: {
            base: { path: 'sing-sub/templates/base.json', content: { outbounds: [{ type: 'direct', tag: 'DR' }] } },
          },
        },
        metadata: {
          schemaVersion: 1,
          entities: {
            'sing-sub/configs/home.json': { order: 0 },
            'sing-sub/templates/base.json': { order: 0 },
          },
        },
      },
    });
    const tokenService = new WebCryptoAuthTokenService(secret);
    const token = await tokenService.issueSubscription({ workspaceId, tokenVersion: 1, purpose: 'subscription' });
    const cacheApi = new InMemoryCacheApi();
    vi.stubGlobal('caches', { default: cacheApi });
    const env = { WORKSPACE_BUCKET: bucket, SUBSCRIPTION_SIGNING_SECRET: secret } as unknown as Env;
    const req = () => new Request(`https://app.example/sub/${token}/home.json`, { headers: { 'User-Agent': 'sing-box/1.14.0' } });
    try {
      const first = await worker.fetch(req(), env);
      expect(first.status).toBe(200);
      const getSpy = vi.spyOn(bucket, 'get');
      const second = await worker.fetch(req(), env);
      expect(second.status).toBe(200);
      expect(await second.text()).toBe(await first.text());
      expect(getSpy.mock.calls.some(([key]) => key === r2ObjectKeys.revision(workspaceId, revisionId))).toBe(false);
    } finally {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });
});
