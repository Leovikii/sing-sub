import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../../worker';
import type { Env } from '../../worker/types';
import { accessAssertion, accessBindings, stubAccessKeys } from '../fakes/cloudflare-access';
import { InMemoryR2Bucket } from '../fakes/in-memory-r2-bucket';
import { R2WorkspaceStore } from '../../worker/infrastructure/r2/r2-workspace-store';
import { R2PrivateMetadataStore } from '../../worker/infrastructure/r2/r2-private-metadata-store';
import { r2ObjectKeys } from '../../worker/infrastructure/r2/r2-object-keys';
import { exportSyncBusinessFiles } from '../../worker/application/sync/export-workspace';
import { WorkspaceConflictError } from '../../worker/application/errors/workspace-conflict';

const path = 'sing-sub/nodes/test.json';
const url = 'https://fixture.example/private?token=never-return';
const userAgent = 'private-agent';
const base = '/api/nodes/remote';
const secret = 'test-secret-for-remote-subscription-only';
async function setup() {
  const bucket = new InMemoryR2Bucket();
  const env = { WORKSPACE_BUCKET: bucket, SUBSCRIPTION_SIGNING_SECRET: secret, ...accessBindings } as unknown as Env;
  const source = { body: 'http://proxy.example:8080#HK', usage: 42 };
  const request = vi.fn(async () => new Response(source.body, { headers: { 'Subscription-Userinfo': 'total=' + source.usage } }));
  stubAccessKeys(async input => {
    const target = new URL(String(input));
    if (target.hostname === 'cloudflare-dns.com') {
      return Response.json({ Status: 0, Answer: target.searchParams.get('type') === 'A' ? [{ type: 1, data: '1.1.1.1' }] : [] });
    }
    return request();
  });
  const headers = { 'Cf-Access-Jwt-Assertion': await accessAssertion(), 'Content-Type': 'application/json' };
  const api = async (endpoint: string, method = 'GET', payload?: object, status = 200) => {
    const response = await worker.fetch(new Request('https://app.example' + endpoint, { method, headers, body: JSON.stringify(payload) }), env);
    const body = await response.text();
    expect(body).not.toContain('never-return');
    expect(body).not.toContain(userAgent);
    expect(response.status).toBe(status);
    const parsed = JSON.parse(body);
    return parsed.data ?? parsed.error;
  };
  const { revision } = await api('/api/bootstrap');
  const bind = (expectedRevision = revision, target = path) => api(base, 'PUT', { path: target, expectedRevision, url, userAgent, intervalHours: 24 });
  const credentials = async () => (await bucket.get(r2ObjectKeys.privateCredentials('primary')))?.text();
  const store = new R2WorkspaceStore(bucket);
  const cron = (hours: number) => worker.scheduled({ cron: '17 3 * * *', scheduledTime: Date.now() + hours * 3600000 } as ScheduledController, env);
  return { api, source, env, bucket, store, credentials, revision, bind, cron, request };
}
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('remote subscriptions', () => {
  it('cleans legacy resolver references once on refresh and preserves inbounds', async () => {
    const { api, source, store, bind } = await setup();
    await bind();
    const { snapshot, revision, headEtag } = await store.read('primary');
    const inbounds = [{ type: 'mixed', tag: 'lan' }];
    const node = { type: 'http', tag: 'HK', server: 'proxy.example', server_port: 8080 };
    const outbounds = [{ ...node, domain_resolver: 'local' }];
    snapshot.assets.nodes.test.content = { inbounds, outbounds };
    snapshot.previousRevisionId = revision;
    snapshot.revisionId = crypto.randomUUID();
    const old = await store.publish({ workspaceId: 'primary', expectedRevision: revision, expectedHeadEtag: headEtag, snapshot });
    source.body = JSON.stringify({ outbounds: [...outbounds, { ...node, detour: 'parent' }] });
    expect((await api(base + '/preview', 'POST', { path })).stats).toEqual({ nodeCount: 1, skippedCount: 1 });
    const refresh = (expectedRevision: string) => api(base + '/refresh', 'POST', { path, expectedRevision });
    const updated = await refresh(old.revision);
    expect(updated.revision).not.toBe(old.revision);
    expect((await store.read('primary')).snapshot.assets.nodes.test.content).toEqual({ inbounds, outbounds: [node] });
    expect((await refresh(updated.revision)).revision).toBe(updated.revision);
  });
  it('requires Access and previews URL and pasted links without writing', async () => {
    const { api, env, revision, store, credentials } = await setup();
    const denied = await worker.fetch(new Request('https://app.example' + base + '/preview', { method: 'POST' }), env);
    expect(denied.status).toBe(401);
    expect(await api(base + '/preview', 'POST', { url })).toMatchObject({ subscriptionInfo: { total: 42 }, stats: { nodeCount: 1 } });
    expect((await api(base + '/preview', 'POST', { rawText: 'http://proxy.example:8000#US' })).outbounds[0].tag).toBe('US');
    expect((await api(base + '/preview', 'POST', { url: 'http://1.1.1.1' }, 400)).code).toBe('REMOTE_URL');
    expect((await store.read('primary')).revision).toBe(revision);
    expect(await credentials()).toBeUndefined();
  });

  it('encrypts, preserves inbounds, skips unchanged and empty downloads, renames and unbinds', async () => {
    const { api, source, store, credentials, revision, bind } = await setup();
    const inbounds = [{ type: 'mixed', tag: 'lan' }];
    const local = await api('/api/file', 'PUT', { path, expectedRevision: revision, content: JSON.stringify({ inbounds }) });
    const bound = await bind(local.revision);
    const encrypted = await credentials();
    expect(encrypted).toContain('ciphertext');
    expect(encrypted).not.toContain('never-return');
    expect(encrypted).not.toContain(userAgent);
    const exported = JSON.stringify(await exportSyncBusinessFiles((await store.read('primary')).snapshot));
    expect(exported).not.toContain('never-return');
    expect(exported).not.toContain(userAgent);
    expect(exported).not.toContain('ciphertext');
    const file = await api('/api/file?path=' + path);
    expect(JSON.parse(file.content)).toMatchObject({ inbounds, outbounds: [{ tag: 'HK' }] });
    source.usage = 91;
    const refresh = { path, expectedRevision: bound.revision };
    expect((await api(base + '/refresh', 'POST', refresh)).revision).toBe(bound.revision);
    expect((await api('/api/assets')).nodes[0].remoteSubscription.subscriptionInfo.total).toBe(91);
    source.body = 'invalid';
    expect((await api(base + '/refresh', 'POST', refresh, 422)).code).toBe('REMOTE_EMPTY');
    expect((await store.read('primary')).revision).toBe(bound.revision);
    const next = 'sing-sub/nodes/new.json';
    const renamed = await api('/api/file', 'PUT', { oldPath: path, path: next, expectedRevision: bound.revision, content: file.content });
    expect(await credentials()).not.toContain(path);
    expect(await credentials()).toContain(next);
    source.body = 'socks://proxy.example:9999#new';
    const updated = await api(base, 'PUT', { path: next, expectedRevision: renamed.revision, intervalHours: 0, tagPrefix: 'A ' });
    expect((await api(base + '/preview', 'POST', { path: next })).outbounds[0].tag).toBe('A new');
    const result = await api(base, 'DELETE', { path: next, expectedRevision: updated.revision });
    expect(result.revision).not.toBe(updated.revision);
    expect(await credentials()).not.toContain(next);
    const unbound = await api('/api/file?path=' + next);
    expect(unbound.metadata.editor?.remoteSubscription).toBeUndefined();
    expect(JSON.parse(unbound.content).inbounds).toEqual(inbounds);
  });

  it('keeps encrypted PAT data independent of rotation and permits recovery and deletion', async () => {
    const { api, bucket, bind, env, credentials } = await setup();
    const vault = new R2PrivateMetadataStore(bucket, secret);
    await vault.create({ workspaceId: 'primary', schemaVersion: 1, updatedAt: new Date().toISOString(),
      github: { pat: 'local-only', owner: 'a', repo: 'r', defaultBranch: 'main' } });
    const bound = await bind();
    env.SUBSCRIPTION_SIGNING_SECRET = secret + '-rotated';
    expect((await api(base + '/refresh', 'POST', { path, expectedRevision: bound.revision }, 422)).code).toBe('REMOTE_CREDENTIAL');
    const replaced = await bind(bound.revision);
    await api('/api/file?path=' + path + '&expectedRevision=' + replaced.revision, 'DELETE');
    expect(await credentials()).not.toContain(path);
    expect((await vault.read('primary'))?.credentials.github?.pat).toBe('local-only');
  });

  it('rejects stale writes, rolls back only the staged credential and binds ciphertext to the path', async () => {
    const { api, bind, revision, credentials, bucket, request } = await setup();
    const saved = await bind();
    const old = await credentials();
    await api(base, 'PUT', { expectedRevision: revision, path, url }, 409);
    expect(request).toHaveBeenCalledTimes(1);
    vi.spyOn(R2WorkspaceStore.prototype, 'publish').mockRejectedValueOnce(new WorkspaceConflictError('a', 'b'));
    await api(base, 'PUT', { expectedRevision: saved.revision, path, url }, 409);
    expect(await credentials()).toEqual(old);
    const data = JSON.parse(old!);
    const moved = 'sing-sub/nodes/moved.json';
    data.remoteSubscriptions[moved] = data.remoteSubscriptions[path];
    await bucket.put(r2ObjectKeys.privateCredentials('primary'), JSON.stringify(data));
    const id = Object.keys(data.remoteSubscriptions[path])[0];
    await expect(new R2PrivateMetadataStore(bucket, secret).source('primary', moved, id)).rejects.toThrow('REMOTE_CREDENTIAL');
    expect((await api(base + '/preview', 'POST', { path })).stats.nodeCount).toBe(1);
  });

  it('caps automatic bindings before download, allowing edits, manual bindings and freed slots', async () => {
    const { api, bind, revision, request, credentials } = await setup();
    for (const intervalHours of [6, 12]) {
      expect((await api(base, 'PUT', { path, url, expectedRevision: revision, intervalHours }, 400)).code).toBe('VALIDATION_FAILED');
    }
    let expectedRevision = revision;
    for (let i = 0; i < 10; i++) {
      expectedRevision = (await bind(expectedRevision, 'sing-sub/nodes/n' + i + '.json')).revision;
    }
    const first = 'sing-sub/nodes/n0.json';
    expectedRevision = (await api(base, 'PUT', { path: first, expectedRevision, intervalHours: 72 })).revision;
    request.mockClear();
    const before = await credentials();
    expect((await api(base, 'PUT', { path, url, expectedRevision }, 422)).code).toBe('REMOTE_LIMIT');
    expect(request).not.toHaveBeenCalled();
    expect(await credentials()).toBe(before);
    expectedRevision = (await api(base, 'PUT', { path, url, expectedRevision, intervalHours: 0 })).revision;
    expect((await api(base, 'PUT', { path, expectedRevision, intervalHours: 168 }, 422)).code).toBe('REMOTE_LIMIT');
    expectedRevision = (await api(base, 'PUT', { path: first, expectedRevision, intervalHours: 0 })).revision;
    expect((await api(base, 'PUT', { path, expectedRevision, intervalHours: 168 })).success).toBe(true);
  });

  it('shares DNS per daily run, bounds concurrency and commits completed downloads at the request limit', async () => {
    const { api, source, revision, store, cron, env } = await setup();
    let expectedRevision = revision;
    let active = 0;
    let peak = 0;
    let redirects = false;
    const network = vi.fn(async (input: RequestInfo | URL) => {
      const target = new URL(String(input));
      if (target.hostname === 'cloudflare-dns.com') {
        return Response.json({ Status: 0, Answer: target.searchParams.get('type') === 'A' ? [{ type: 1, data: '1.1.1.1' }] : [] });
      }
      if (!redirects) return new Response(source.body);
      active++;
      peak = Math.max(active, peak);
      await new Promise(resolve => setTimeout(resolve, 8));
      active--;
      const hop = Number(target.searchParams.get('hop') ?? 0);
      if (hop === 3) return new Response('http://proxy.example:8080#new');
      target.searchParams.set('hop', String(hop + 1));
      return Response.redirect(target.href);
    });
    stubAccessKeys(network);
    for (let i = 0; i < 10; i++) {
      expectedRevision = (await api(base, 'PUT', { path: 'sing-sub/nodes/n' + i + '.json', expectedRevision,
        url: 'https://provider.example/' + i })).revision;
    }
    redirects = true;
    network.mockClear();
    await worker.scheduled({ cron: '0 * * * *', scheduledTime: Date.now() + 86400000 } as ScheduledController, env);
    expect(network).not.toHaveBeenCalled();
    const publish = vi.spyOn(R2WorkspaceStore.prototype, 'publish').mockRejectedValueOnce(new WorkspaceConflictError('a', 'b'));
    await cron(24);
    expect(peak).toBe(4);
    expect(network).toHaveBeenCalledTimes(40);
    const dnsCalls = () => network.mock.calls.filter(([target]) => String(target).startsWith('https://cloudflare-dns.com/'));
    expect(dnsCalls()).toHaveLength(2);
    expect(publish).toHaveBeenCalledTimes(2);
    const current = await store.read('primary');
    expect(current.snapshot.previousRevisionId).toBe(expectedRevision);
    const updatedCount = async () => Object.values((await store.read('primary')).snapshot.assets.nodes)
      .filter(asset => JSON.stringify(asset.content).includes('"new"')).length;
    const updated = await updatedCount();
    expect(updated).toBeGreaterThan(0);
    expect(updated).toBeLessThan(10);
    const states = await new R2PrivateMetadataStore(env.WORKSPACE_BUCKET, secret).observations('primary');
    expect(Object.keys(states)).toHaveLength(updated);
    network.mockClear();
    await cron(25);
    expect(dnsCalls()).toHaveLength(2);
    expect(await updatedCount()).toBe(10);
  });

  it('applies the one-hour grace once per day and skips disabled subscriptions', async () => {
    const { api, bind, cron, source, revision, request, store } = await setup();
    let expected = revision;
    for (const name of ['one', 'two', 'three', 'four', 'five']) {
      expected = (await bind(expected, 'sing-sub/nodes/' + name + '.json')).revision;
    }
    request.mockClear();
    const disabled = await api(base, 'PUT', { path: 'sing-sub/nodes/five.json', expectedRevision: expected, intervalHours: 0 });
    expect(request).not.toHaveBeenCalled();
    source.body = 'invalid';
    await cron(22.9);
    expect(request).not.toHaveBeenCalled();
    await cron(23);
    expect(request).toHaveBeenCalledTimes(4);
    await cron(24);
    expect(request).toHaveBeenCalledTimes(4);
    const assets = await api('/api/assets');
    expect(assets.nodes.filter((item: { remoteSubscription: { lastErrorCode?: string } }) =>
      item.remoteSubscription.lastErrorCode === 'REMOTE_EMPTY')).toHaveLength(4);
    expect((await store.read('primary')).revision).toBe(disabled.revision);
  });

  it('updates outbounds without dropping unrelated fields or saving private checks in snapshots', async () => {
    const { api, bind, revision, source, store, env, credentials } = await setup();
    const created = await api('/api/file', 'PUT', { path, expectedRevision: revision, content: '{"label":"keep","outbounds":[]}' });
    const bound = await bind(created.revision);
    source.body = 'http://foo.example:443#changed';
    const updated = await api(base + '/refresh', 'POST', { path, expectedRevision: bound.revision });
    expect(updated.stats.nodeCount).toBe(1);
    const { snapshot } = await store.read('primary');
    expect(snapshot.assets.nodes.test.content).toMatchObject({ label: 'keep', outbounds: [{ tag: 'changed' }] });
    expect(JSON.stringify(snapshot)).not.toContain('lastCheckedAt');
    env.SUBSCRIPTION_SIGNING_SECRET = secret + 'rotated';
    await api(base, 'DELETE', { path, expectedRevision: updated.revision });
    expect(await credentials()).not.toContain(path);
  });

  it('checks due subscriptions once, batches changed nodes, and retries one CAS conflict', async () => {
    const { source, store, bind, cron, request } = await setup();
    const first = await bind();
    const second = await bind(first.revision, 'sing-sub/nodes/two.json');
    request.mockClear();
    await cron(1);
    expect(request).not.toHaveBeenCalled();
    await cron(24);
    await cron(25);
    expect(request).toHaveBeenCalledTimes(2);
    expect((await store.read('primary')).revision).toBe(second.revision);
    source.body = 'http://proxy.example:8080#updated';
    const publish = vi.spyOn(R2WorkspaceStore.prototype, 'publish').mockRejectedValueOnce(new WorkspaceConflictError('a', 'b'));
    await cron(48);
    expect(publish).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenCalledTimes(4);
    const current = await store.read('primary');
    expect(current.snapshot.previousRevisionId).toBe(second.revision);
    for (const node of Object.values(current.snapshot.assets.nodes)) expect(node.content).toMatchObject({ outbounds: [{ tag: 'updated' }] });
  });
});
