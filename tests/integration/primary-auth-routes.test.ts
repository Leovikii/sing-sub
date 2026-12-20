import { accessAssertion, accessBindings, stubAccessKeys } from '../fakes/cloudflare-access';
import { persistCurrentWorkspace, projectWorkspace } from '../../worker/lib/workspace-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceSnapshot } from '../../shared';
import type { Env } from '../../worker/types';
import { r2ObjectKeys } from '../../worker/infrastructure/r2/r2-object-keys';
import { R2WorkspaceStore } from '../../worker/infrastructure/r2/r2-workspace-store';
import { InMemoryR2Bucket } from '../fakes/in-memory-r2-bucket';
import { InMemoryCacheApi } from '../fakes/in-memory-cache-api';
import worker from '../../worker/index';
import { CacheApiResponseCache } from '../../worker/infrastructure/cache/cache-api-response-cache';

function snapshot(): WorkspaceSnapshot {
  return {
    schemaVersion: 6,
    workspaceId: 'primary',
    revisionId: 'revision-1',
    previousRevisionId: null,
    createdAt: '2026-07-14T12:00:00.000Z',
    settings: { tokenVersion: 1 },
    profiles: [],
    assets: { nodes: {}, templates: {} },
    metadata: { schemaVersion: 1, entities: {} },
  };
}

function environment(bucket: InMemoryR2Bucket): Env {
  return {
    WORKSPACE_BUCKET: bucket,
    ...accessBindings,
    SUBSCRIPTION_SIGNING_SECRET: 'subscription-secret-with-at-least-32-bytes',
  } as unknown as Env;
}

async function data(response: Response) {
  return (await response.json() as { data: unknown }).data;
}

beforeEach(() => { stubAccessKeys(); });
afterEach(() => vi.unstubAllGlobals());

describe('primary workspace auth routes', () => {
  it('exposes persisted configuration times for every resource kind and leaves them unchanged on conflicts and reads', async () => {
    const bucket = new InMemoryR2Bucket();
    const store = new R2WorkspaceStore(bucket);
    await store.create({ workspaceId: 'primary', snapshot: snapshot() });
    const env = environment(bucket);
    const assertion = await accessAssertion();
    let revision = 'revision-1';
    for (const kind of ['nodes', 'templates'] as const) {
      const path = `sing-sub/${kind}/timed.json`;
      const content = { outbounds: [] };
      const response = await worker.fetch(new Request('https://example.com/api/file', {
        method: 'PUT', headers: { 'Cf-Access-Jwt-Assertion': assertion },
        body: JSON.stringify({ path, content: JSON.stringify(content), expectedRevision: revision }),
      }), env);
      expect(response.status).toBe(200);
      revision = (await data(response) as { revision: string }).revision;
      const saved = await store.read('primary');
      expect(saved.snapshot.assets[kind].timed.updatedAt).toBe(saved.snapshot.createdAt);
    }
    const before = await store.read('primary');
    const list = await worker.fetch(new Request('https://example.com/api/assets', { headers: { 'Cf-Access-Jwt-Assertion': assertion } }), env);
    const summaries = await data(list) as Record<string, Array<{ updatedAt?: string }>>;
    for (const kind of ['nodes', 'templates'] as const) {
      expect(summaries[kind][0].updatedAt).toBe(before.snapshot.assets[kind].timed.updatedAt);
    }
    const conflict = await worker.fetch(new Request('https://example.com/api/file', {
      method: 'PUT', headers: { 'Cf-Access-Jwt-Assertion': assertion },
      body: JSON.stringify({ path: 'sing-sub/nodes/timed.json', content: '{}', expectedRevision: 'revision-1' }),
    }), env);
    expect(conflict.status).toBe(409);
    expect((await store.read('primary')).snapshot).toEqual(before.snapshot);
  });

  it('denies anonymous bootstrap and initializes the workspace once under concurrent authorized requests', async () => {
    const bucket = new InMemoryR2Bucket();
    const env = environment(bucket);
    const url = 'https://example.com/api/bootstrap';
    expect((await worker.fetch(new Request(url), env)).status).toBe(401);
    expect(await bucket.get('workspaces/primary/head.json')).toBeNull();
    const headers = { 'Cf-Access-Jwt-Assertion': await accessAssertion() };
    expect((await worker.fetch(new Request(url, { headers }), { ...env, ACCESS_AUDIENCE: undefined })).status).toBe(401);
    const responses = await Promise.all([1, 2].map(() => worker.fetch(new Request(url, { headers }), env)));
    for (const response of responses) {
      expect(response.status).toBe(200);
      expect(response.headers.has('Set-Cookie')).toBe(false);
    }
    const [first, second] = await Promise.all(responses.map(data));
    expect(first).toEqual(second);
    expect(first).toMatchObject({ settings: { subToken: expect.stringMatching(/^s2\./) }, state: { profiles: [] } });
    expect(await bucket.get(r2ObjectKeys.privateCredentials('primary'))).toBeNull();
  });

  it('does not expose the removed login and logout endpoints', async () => {
    for (const path of ['/api/login', '/api/logout', '/api/github-sync/push', '/api/github-sync/pull']) {
      expect((await worker.fetch(new Request('https://example.com' + path, { method: 'POST' }), environment(new InMemoryR2Bucket()))).status).toBe(404);
    }
  });

  it('rejects inherited asset names until created and clears explicit metadata', async () => {
    const bucket = new InMemoryR2Bucket();
    const store = new R2WorkspaceStore(bucket);
    await store.create({ workspaceId: 'primary', snapshot: snapshot() });
    const env = environment(bucket);
    const headers = { 'Cf-Access-Jwt-Assertion': await accessAssertion() };
    const path = 'sing-sub/nodes/constructor.json';
    const endpoint = 'https://example.com/api/file';
    expect((await worker.fetch(new Request(`${endpoint}?path=${path}`, { headers }), env)).status).toBe(404);

    const put = (payload: Record<string, unknown>) => worker.fetch(new Request(endpoint, {
      method: 'PUT', headers,
      body: JSON.stringify({ path, content: '{"outbounds":[{"type":"http","tag":"node"}]}', ...payload }),
    }), env);
    const created = await put({ expectedRevision: 'revision-1', sha: null, metadata: {
      note: 'note',
    } });
    expect(created.status).toBe(200);
    const { revision } = await data(created) as { revision: string };
    expect((await put({ expectedRevision: revision, sha: null })).status).toBe(409);
    expect((await put({ expectedRevision: revision, sha: null, path: 'sing-sub/nodes/Constructor.json' })).status).toBe(409);
    expect((await put({ expectedRevision: revision, sha: revision, metadata: {} })).status).toBe(200);
    const read = await store.read('primary');
    expect(read.snapshot.metadata?.entities[path]).not.toHaveProperty('note');
    expect(read.snapshot.metadata?.entities[path]).not.toHaveProperty('editor');
  });

  it('requires explicit reset and rejects stale or repeated requests', async () => {
    const bucket = new InMemoryR2Bucket();
    await new R2WorkspaceStore(bucket).create({ workspaceId: 'primary', snapshot: snapshot() });
    const put = vi.spyOn(bucket, 'put');
    const headers = { 'Cf-Access-Jwt-Assertion': await accessAssertion() };
    const reset = (fields: object, legacy = false) => worker.fetch(new Request('https://example.com/api/' +
      (legacy ? 'settings' : 'subscription-token/reset'), {
      method: legacy ? 'PUT' : 'POST', headers,
      body: JSON.stringify({ expectedRevision: 'revision-1', ...fields }),
    }), environment(bucket));
    expect((await reset({ rotateSubscriptionToken: false }, true)).status).toBe(404);
    for (const payload of [{}, { confirm: false }, { rotateSubscriptionToken: true }]) {
      expect((await reset(payload)).status).toBe(400);
    }
    expect(put).not.toHaveBeenCalled();
    expect((await reset({ confirm: true })).status).toBe(200);
    expect((await reset({ confirm: true })).status).toBe(409);
  });

  it('rejects cross-origin writes even with a valid Access assertion', async () => {
    const env = environment(new InMemoryR2Bucket());
    const response = await worker.fetch(new Request('https://example.com/api/subscription-token/reset', {
      method: 'POST', headers: { Origin: 'https://elsewhere.test', 'Cf-Access-Jwt-Assertion': await accessAssertion() },
    }), env);
    expect(response.status).toBe(403);
  });

  it('publishes profiles through expected revision and rejects stale saves', async () => {
    const bucket = new InMemoryR2Bucket();
    await new R2WorkspaceStore(bucket).create({ workspaceId: 'primary', snapshot: snapshot() });
    const env = environment(bucket);
    const assertion = await accessAssertion();
    const state = {
      profiles: [{
        name: 'default',
        templateUrl: '',
        nodesPaths: [],
        rules: [],
        inboundRules: [],
        order: 0,
      }],
    };

    const saved = await worker.fetch(new Request('https://example.com/api/state', {
      method: 'PUT',
      headers: { 'Cf-Access-Jwt-Assertion': assertion, 'Content-Type': 'application/json' },
      body: JSON.stringify({ state, expectedRevision: 'revision-1' }),
    }), env);
    expect(saved.status).toBe(200);
    const savedData = await data(saved) as { revision: string };
    expect(savedData.revision).not.toBe('revision-1');

    const stale = await worker.fetch(new Request('https://example.com/api/state', {
      method: 'PUT',
      headers: { 'Cf-Access-Jwt-Assertion': assertion, 'Content-Type': 'application/json' },
      body: JSON.stringify({ state, expectedRevision: 'revision-1' }),
    }), env);
    expect(stale.status).toBe(409);
    await expect(stale.json()).resolves.toMatchObject({
      error: { code: 'REVISION_CONFLICT', details: { actualRevision: savedData.revision } },
    });
  });

  it('creates, reads, rotates access for, and deletes R2 assets through revisioned routes', async () => {
    const bucket = new InMemoryR2Bucket();
    await new R2WorkspaceStore(bucket).create({ workspaceId: 'primary', snapshot: snapshot() });
    const env = environment(bucket);
    const assertion = await accessAssertion();
    const bootstrap = await worker.fetch(new Request('https://example.com/api/bootstrap', { headers: { 'Cf-Access-Jwt-Assertion': assertion } }), env);
    const initialToken = (await data(bootstrap) as { settings: { subToken: string } }).settings.subToken;

    const created = await worker.fetch(new Request('https://example.com/api/file', {
      method: 'PUT',
      headers: { 'Cf-Access-Jwt-Assertion': assertion, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        path: 'sing-sub/nodes/default.json',
        content: '{"outbounds":[]}',
        expectedRevision: 'revision-1',
      }),
    }), env);
    expect(created.status).toBe(200);
    const createdData = await data(created) as { revision: string };

    const loaded = await worker.fetch(new Request(
      'https://example.com/api/file?path=sing-sub%2Fnodes%2Fdefault.json',
      { headers: { 'Cf-Access-Jwt-Assertion': assertion } },
    ), env);
    await expect(data(loaded)).resolves.toMatchObject({
      content: expect.stringContaining('"outbounds"'),
      sha: createdData.revision,
    });

    const rotated = await worker.fetch(new Request('https://example.com/api/subscription-token/reset', {
      method: 'POST',
      headers: { 'Cf-Access-Jwt-Assertion': assertion, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        expectedRevision: createdData.revision,
        confirm: true,
      }),
    }), env);
    expect(rotated.status).toBe(200);
    const rotatedData = await data(rotated) as { revision: string; subToken: string };
    expect(rotatedData.subToken).not.toBe(initialToken);

    const deleted = await worker.fetch(new Request(
      `https://example.com/api/file?path=sing-sub%2Fnodes%2Fdefault.json&expectedRevision=${encodeURIComponent(rotatedData.revision)}`,
      { method: 'DELETE', headers: { 'Cf-Access-Jwt-Assertion': assertion } },
    ), env);
    expect(deleted.status).toBe(200);
    const missing = await worker.fetch(new Request(
      'https://example.com/api/file?path=sing-sub%2Fnodes%2Fdefault.json',
      { headers: { 'Cf-Access-Jwt-Assertion': assertion } },
    ), env);
    expect(missing.status).toBe(404);
  });

  it('rejects malformed node writes and updates only affected references on rename and delete', async () => {
    const bucket = new InMemoryR2Bucket();
    const original = snapshot();
    const path = 'sing-sub/nodes/a.json';
    const next = 'sing-sub/nodes/b.json';
    const other = 'sing-sub/nodes/c.json';
    original.assets.nodes = { a: { path, content: {} }, c: { path: other, content: {} } };
    original.profiles = [{ name: 'home', templateUrl: '', nodesPaths: [other, path], rules: [], inboundRules: [], order: 0 }];
    await new R2WorkspaceStore(bucket).create({ workspaceId: 'primary', snapshot: original });
    const env = environment(bucket);
    const headers = { 'Cf-Access-Jwt-Assertion': await accessAssertion(), 'Content-Type': 'application/json' };
    const put = (content: string) => worker.fetch(new Request('https://example.com/api/file', {
      method: 'PUT', headers, body: JSON.stringify({ oldPath: path, path: next, content, expectedRevision: 'revision-1' }),
    }), env);
    expect((await put('[]')).status).toBe(400);
    expect((await put('{"inbounds":[{"tag":"a"}]}')).status).toBe(400);
    const saved = await data(await put('{"outbounds":[]}')) as { revision: string };
    expect(saved).toMatchObject({ state: { profiles: [{ nodesPaths: [other, next] }] } });
    const deleted = await worker.fetch(new Request('https://example.com/api/file?path=' + next + '&expectedRevision=' + saved.revision,
      { method: 'DELETE', headers }), env);
    expect(await data(deleted)).toMatchObject({ state: { profiles: [{ nodesPaths: [other] }] } });
  });

  it('rejects removed adapter assets without publishing a revision', async () => {
    const bucket = new InMemoryR2Bucket();
    await new R2WorkspaceStore(bucket).create({ workspaceId: 'primary', snapshot: snapshot() });
    const env = environment(bucket);
    const assertion = await accessAssertion();
    const invalid = await worker.fetch(new Request('https://example.com/api/file', {
      method: 'PUT',
      headers: { 'Cf-Access-Jwt-Assertion': assertion, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        path: 'sing-sub/adapters/custom.json',
        content: JSON.stringify({ schemaVersion: 1, name: 'other', replacements: [] }),
        expectedRevision: 'revision-1',
      }),
    }), env);
    expect(invalid.status).toBe(400);

    const saved = await worker.fetch(new Request('https://example.com/api/file', {
      method: 'PUT',
      headers: { 'Cf-Access-Jwt-Assertion': assertion, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        path: 'sing-sub/adapters/custom.json',
        content: JSON.stringify({
          schemaVersion: 1,
          name: 'custom',
          replacements: [{ path: ['inbounds'], value: [] }],
        }),
        expectedRevision: 'revision-1',
      }),
    }), env);
    expect(saved.status).toBe(400);
    await expect(new R2WorkspaceStore(bucket).read('primary')).resolves.toMatchObject({
      revision: 'revision-1',
      snapshot: { assets: { nodes: {}, templates: {} } },
    });
  });

  it('builds subscriptions from the current revision, bypasses stale cache, and invalidates rotated tokens', async () => {
    const bucket = new InMemoryR2Bucket();
    const configured = snapshot();
    configured.profiles = [{
      name: 'default',
      note: 'Profile management note',
      templateUrl: 'sing-sub/templates/default.json',
      nodesPaths: [],
      rules: [],
      inboundRules: [],
      order: 0,
    }];
    configured.assets.templates.default = {
      path: 'sing-sub/templates/default.json',
      note: 'Windows GUI',
      content: {
        outbounds: [{ type: 'direct', tag: 'direct' }],
        log: { level: 'info' },
        route: {
          rule_set: [{ tag: 'public-rules', url: 'https://rules.example.org/public-rules.srs' }],
        },
      },
    };
    await new R2WorkspaceStore(bucket).create({ workspaceId: 'primary', snapshot: configured });
    const env = environment(bucket);
    const cache = new InMemoryCacheApi();
    vi.stubGlobal('caches', { default: cache });
    await new CacheApiResponseCache(cache).put({
      workspaceId: 'primary', revision: 'revision-1', entityId: 'profile-v2-default',
    }, { body: new TextEncoder().encode('{"note":"stale contaminated config"}'), contentType: 'application/json' }, 300);
    const assertion = await accessAssertion();
    const bootstrap = await worker.fetch(new Request('https://example.com/api/bootstrap', { headers: { 'Cf-Access-Jwt-Assertion': assertion } }), env);
    const settings = (await data(bootstrap) as { settings: { subToken: string } }).settings;
    const existingToken = 's2.S9eoNkl-jvvmRRPBGW0y3w';
    expect(settings).toEqual({ subToken: existingToken });
    const subscriptionUrl = `https://example.com/sub/${existingToken}/default.json`;
    const read = vi.spyOn(bucket, 'get');

    const legacyTokenResponse = await worker.fetch(new Request(
      'https://example.com/sub/v1.legacy.payload/default.json',
      { headers: { 'User-Agent': 'sing-box/1.12' } },
    ), env);
    expect(legacyTokenResponse.status).toBe(404);
    const overlong = await worker.fetch(new Request(
      `https://example.com/sub/${existingToken}/${'a'.repeat(129)}.json`,
      { headers: { 'User-Agent': 'sing-box/1.12' } },
    ), env);
    expect(overlong.status).toBe(400);
    expect(read).not.toHaveBeenCalled();
    const headKey = 'workspaces/primary/head.json';
    bucket.forcePut(headKey, await (await bucket.get(headKey))!.text());

    const first = await worker.fetch(new Request(subscriptionUrl, {
      headers: { 'User-Agent': 'sing-box/1.12' },
    }), env);
    expect(first.status).toBe(200);
    expect(first.headers.get('Cache-Control')).toBe('private, no-store');
    expect(first.headers.get('Profile-Update-Interval')).toBe('1');
    expect(await first.text()).toContain('"level": "info"');
    const normalizedSubscription = await worker.fetch(new Request(subscriptionUrl, {
      headers: { 'User-Agent': 'sing-box/1.12' },
    }), env);
    const normalizedBody = await normalizedSubscription.text();
    expect(normalizedBody).toContain('https://rules.example.org/public-rules.srs');
    expect(normalizedBody).not.toContain('legacy-token');

    const draft = await worker.fetch(new Request('https://example.com/api/preview', {
      method: 'POST', headers: { 'Cf-Access-Jwt-Assertion': assertion, 'Content-Type': 'application/json' },
      body: JSON.stringify(configured.profiles[0]),
    }), env);
    expect(draft.status).toBe(200);
    const draftData = await data(draft) as { content: string };
    for (const content of [normalizedBody, draftData.content]) {
      const config = JSON.parse(content);
      expect(config).not.toHaveProperty('note');
      expect(config).not.toHaveProperty('_sing_sub');
      expect(config.outbounds[0]).not.toHaveProperty('note');
      expect(config.log.level).toBe('info');
    }
    const source = await worker.fetch(new Request('https://example.com/api/file?path=sing-sub/templates/default.json', {
      headers: { 'Cf-Access-Jwt-Assertion': assertion },
    }), env);
    const separated = await data(source) as { content: string; metadata: { note: string } };
    expect(JSON.parse(separated.content)).not.toHaveProperty('note');
    expect(JSON.parse(separated.content)).not.toHaveProperty('_sing_sub');
    expect(separated.metadata.note).toBe('Windows GUI');
    expect((await new R2WorkspaceStore(bucket).read('primary')).snapshot).toEqual(projectWorkspace(persistCurrentWorkspace(configured)));


    const updated = await worker.fetch(new Request('https://example.com/api/file', {
      method: 'PUT',
      headers: { 'Cf-Access-Jwt-Assertion': assertion, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        path: 'sing-sub/templates/default.json',
        content: '{"log":{"level":"warn"}}',
        expectedRevision: 'revision-1',
      }),
    }), env);
    const updatedData = await data(updated) as { revision: string };
    const second = await worker.fetch(new Request(subscriptionUrl, {
      headers: { 'User-Agent': 'sing-box/1.12' },
    }), env);
    expect(second.status).toBe(200);
    expect(await second.text()).toContain('"level": "warn"');

    const rotated = await worker.fetch(new Request('https://example.com/api/subscription-token/reset', {
      method: 'POST',
      headers: { 'Cf-Access-Jwt-Assertion': assertion, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        expectedRevision: updatedData.revision,
        confirm: true,
      }),
    }), env);
    expect(rotated.status).toBe(200);
    const reset = await data(rotated) as { revision: string };
    const undo = await worker.fetch(new Request('https://example.com/api/backup/undo', {
      method: 'POST', headers: { 'Cf-Access-Jwt-Assertion': assertion, 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedRevision: reset.revision, confirm: true }),
    }), env);
    expect(undo.status).toBe(200);
    expect((await new R2WorkspaceStore(bucket).read('primary')).snapshot.assets.templates.default.content)
      .toMatchObject({ log: { level: 'info' } });
    read.mockClear();
    const invalidated = await worker.fetch(new Request(subscriptionUrl, {
      headers: { 'User-Agent': 'sing-box/1.12' },
    }), env);
    expect(invalidated.status).toBe(404);
    expect(read.mock.calls).toEqual([['workspaces/primary/head.json']]);
  });

  it.each([
    ['/rules/old.json', 'GET'],
    ['/rules/old.srs', 'GET'],
    ['/internal/srs-jobs/old/source', 'GET'],
    ['/internal/srs-jobs/old/complete', 'PUT'],
    ['/internal/srs-jobs/old/failed', 'POST'],
    ['/api/srs-compiler', 'GET'],
    ['/api/rulesets/old/build', 'POST'],
  ])('returns 404 for the retired route %s (%s)', async (path, method) => {
    const env = environment(new InMemoryR2Bucket());
    const response = await worker.fetch(new Request('https://example.com' + path, { method }), env);
    expect(response.status).toBe(404);
    expect(response.headers.get('Content-Type')).toContain('application/json');
  });
});
