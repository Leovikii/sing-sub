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
const url = 'https://1.1.1.1/private?token=never-return';
const userAgent = 'private-agent';
const base = '/api/nodes/remote';
const secret = 'test-secret-for-remote-subscription-only';
async function setup() {
  const bucket = new InMemoryR2Bucket();
  const env = { WORKSPACE_BUCKET: bucket, SUBSCRIPTION_SIGNING_SECRET: secret, ...accessBindings } as unknown as Env;
  const source = { body: 'http://proxy.example:8080#HK', usage: 42 };
  const request = vi.fn(async () => new Response(source.body, { headers: { 'Subscription-Userinfo': 'total=' + source.usage } }));
  stubAccessKeys(request);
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
  const bind = (expectedRevision = revision, target = path) => api(base, 'PUT', { path: target, expectedRevision, url, userAgent, intervalHours: 6 });
  const credentials = async () => (await bucket.get(r2ObjectKeys.privateCredentials('primary')))?.text();
  const store = new R2WorkspaceStore(bucket);
  const cron = (hours: number) => worker.scheduled({ cron: '0 * * * *', scheduledTime: Date.now() + hours * 3600000 } as ScheduledController, env);
  return { api, source, env, bucket, store, credentials, revision, bind, cron, request };
}
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('remote subscriptions', () => {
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

  it('limits hourly downloads, progresses past failures and skips disabled subscriptions', async () => {
    const { api, bind, cron, source, revision, request, store } = await setup();
    let expected = revision;
    for (const name of ['one', 'two', 'three', 'four', 'five']) {
      expected = (await bind(expected, 'sing-sub/nodes/' + name + '.json')).revision;
    }
    request.mockClear();
    const disabled = await api(base, 'PUT', { path: 'sing-sub/nodes/five.json', expectedRevision: expected, intervalHours: 0 });
    expect(request).not.toHaveBeenCalled();
    source.body = 'invalid';
    await cron(7);
    expect(request).toHaveBeenCalledTimes(3);
    await cron(8);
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
    await cron(7);
    await cron(8);
    expect(request).toHaveBeenCalledTimes(2);
    expect((await store.read('primary')).revision).toBe(second.revision);
    source.body = 'http://proxy.example:8080#updated';
    const publish = vi.spyOn(R2WorkspaceStore.prototype, 'publish').mockRejectedValueOnce(new WorkspaceConflictError('a', 'b'));
    await cron(14);
    expect(publish).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenCalledTimes(4);
    const current = await store.read('primary');
    expect(current.snapshot.previousRevisionId).toBe(second.revision);
    for (const node of Object.values(current.snapshot.assets.nodes)) expect(node.content).toMatchObject({ outbounds: [{ tag: 'updated' }] });
  });
});
