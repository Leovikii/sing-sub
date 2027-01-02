import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatBackup, parseBackup } from '../../shared/backup';
import worker from '../../worker';
import type { Env } from '../../worker/types';
import { accessAssertion, accessBindings, stubAccessKeys } from '../fakes/cloudflare-access';
import { InMemoryR2Bucket } from '../fakes/in-memory-r2-bucket';
import { R2RetentionService } from '../../worker/infrastructure/r2/r2-retention-service';
import { R2WorkspaceStore } from '../../worker/infrastructure/r2/r2-workspace-store';
import { R2PrivateMetadataStore } from '../../worker/infrastructure/r2/r2-private-metadata-store';
import { r2ObjectKeys } from '../../worker/infrastructure/r2/r2-object-keys';
import { refreshRemote } from '../../worker/application/commands/subscription/refresh';
import { DownloadBudgetExceeded } from '../../worker/application/ports/remote-subscription';
import { WorkspaceConflictError } from '../../worker/application/errors/workspace-conflict';

const path = 'sing-sub/nodes/test.json';
const url = 'https://fixture.example/private?token=never-return';
const userAgent = 'private-agent';
const base = '/api/assets/remote';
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
    if (endpoint.startsWith('/api/backup/')) expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    if (endpoint !== '/api/backup/download') {
      expect(body).not.toContain('never-return');
      expect(body).not.toContain(userAgent);
    }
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

describe('manual batch refresh', () => {
  const endpoint = base + '/refresh';

  it('validates the target and revision before downloading, including empty kinds', async () => {
    const { api, revision, request } = await setup();
    const batch = { kind: 'nodes', expectedRevision: revision };
    await api(endpoint, 'POST', { ...batch, path }, 400);
    await api(endpoint, 'POST', { ...batch, kind: 'all' }, 400);
    await api(endpoint, 'POST', { ...batch, expectedRevision: 'stale' }, 409);
    expect(await api(endpoint, 'POST', batch)).toEqual({
      revision, summary: { total: 0, updated: 0, unchanged: 0, failed: 0, deferred: 0 },
    });
    expect(request).not.toHaveBeenCalled();
  });

  it('includes manual sources, isolates kinds and keeps successful changes on partial failure', async () => {
    const { api, bind, request, source } = await setup();
    const first = await bind();
    const second = await api(base, 'PUT', { path: 'sing-sub/nodes/manual.json', url, intervalHours: 0, expectedRevision: first.revision });
    source.body = '{"route":{}}';
    const template = await bind(second.revision, 'sing-sub/templates/manual.json');
    const refresh = (expectedRevision: string, kind = 'nodes') => api(endpoint, 'POST', { kind, expectedRevision });
    const publish = vi.spyOn(R2WorkspaceStore.prototype, 'publish');
    const observe = vi.spyOn(R2PrivateMetadataStore.prototype, 'observe');
    const unchanged = await refresh(template.revision, 'templates');
    expect(unchanged).toEqual({ revision: template.revision, summary: { total: 1, updated: 0, unchanged: 1, failed: 0, deferred: 0 } });
    expect(publish).not.toHaveBeenCalled();
    expect(observe).toHaveBeenCalledTimes(1);
    source.body = 'http://proxy.example:8080#changed';
    request.mockResolvedValueOnce(new Response('invalid'));
    const partial = await refresh(unchanged.revision);
    expect(partial.summary).toEqual({ total: 2, updated: 1, unchanged: 0, failed: 1, deferred: 0 });
    expect(publish).toHaveBeenCalledTimes(1);
    expect(observe).toHaveBeenCalledTimes(2);
    expect((await api('/api/assets')).nodes).toContainEqual(expect.objectContaining({
      remoteSubscription: expect.objectContaining({ lastStatus: 'error', lastErrorCode: 'REMOTE_EMPTY' }),
    }));
    const fixed = await refresh(partial.revision);
    expect(fixed.summary).toEqual({ total: 2, updated: 1, unchanged: 1, failed: 0, deferred: 0 });
    expect((await refresh(fixed.revision)).revision).toBe(fixed.revision);
    expect(publish).toHaveBeenCalledTimes(2);
  });

  it('counts both interrupted and unstarted jobs as deferred without marking failures', async () => {
    const { bind, revision, store, bucket } = await setup();
    let expectedRevision = revision;
    for (let i = 0; i < 5; i++) expectedRevision = (await bind(expectedRevision, 'sing-sub/nodes/n' + i + '.json')).revision;
    const download = vi.fn(async () => { throw new DownloadBudgetExceeded(); });
    const result = await refreshRemote({
      workspaceStore: store, privateMetadataStore: new R2PrivateMetadataStore(bucket, secret), download,
    }, 'primary', new Date().toISOString(), { expectedRevision, kind: 'nodes' });
    expect(download).toHaveBeenCalledTimes(4);
    expect(result.revision).toBe(expectedRevision);
    expect(result.summary).toEqual({ total: 5, updated: 0, unchanged: 0, failed: 0, deferred: 5 });
  });
});

describe('backup status and undo', () => {
  const status = '/api/backup/webdav';
  const undo = '/api/backup/undo';
  const download = '/api/backup/download';
  const template = 'sing-sub/templates/home.json';
  const confirm = (expectedRevision: string) => ({ expectedRevision, confirm: true });

  it('reports undoAt via webdav status without publishing revisions on export', async () => {
    const { api, bucket, revision, store, bind } = await setup();
    expect((await api(status)).undoAt).toBeUndefined();
    await api(download, 'POST', { modules: ['nodes'] });
    await api(download, 'POST', { modules: ['templates', 'nodes', 'configs'] });
    expect((await store.read('primary')).revision).toBe(revision);
    await bind();
    const get = vi.spyOn(bucket, 'get');
    expect(await api(status)).toMatchObject({ state: 'off', undoAt: expect.any(String) });
    expect(get.mock.calls).toEqual([[r2ObjectKeys.webdav('primary')], [r2ObjectKeys.head('primary')]]);
    get.mockRestore();
  });

  it('preserves unchanged template order and times on a mixed restore and undo', async () => {
    const { api, revision, store } = await setup();
    const first = await api('/api/file', 'PUT', { path: template, content: '{"b":1,"a":2}', expectedRevision: revision });
    const second = await api('/api/file', 'PUT', { path: 'sing-sub/templates/other.json', content: '{}', expectedRevision: first.revision });
    const before = await store.read('primary');
    const { data } = parseBackup((await api(download, 'POST')).text);
    data.entries[0].content = { a: 2, b: 1 };
    data.entries[1].note = 'edited';
    data.entries.reverse();
    const restored = await api('/api/backup/restore', 'POST', { ...confirm(second.revision), text: formatBackup(data) });
    const { snapshot } = await store.read('primary');
    expect(snapshot.metadata.entities[template].order).toBe(1);
    expect(snapshot.assets.templates.other.updatedAt).toBe(snapshot.createdAt);
    expect(snapshot.assets.templates.other.note).toBe('edited');
    await api(undo, 'POST', confirm(restored.revision));
    const undone = (await store.read('primary')).snapshot;
    expect(undone.metadata.entities[template].order).toBe(0);
    for (const item of [snapshot, undone]) {
      expect(item.assets.templates.home.updatedAt).toBe(before.snapshot.assets.templates.home.updatedAt);
      expect(JSON.stringify(item.assets.templates.home.content)).toBe('{"b":1,"a":2}');
    }
  });

  it('does not record oversized downloads or accept a file that omits a subscription URL', async () => {
    const { api, bind, store } = await setup();
    const bound = await bind();
    const { data } = parseBackup((await api(download, 'POST', { modules: ['nodes'] })).text);
    delete data.entries[0].content.url;
    await api('/api/backup/restore', 'POST', { ...confirm(bound.revision), text: formatBackup(data) }, 400);
    const current = await store.read('primary');
    const large = structuredClone(current.snapshot);
    large.revisionId = 'oversized';
    large.previousRevisionId = current.revision;
    large.metadata.entities[path].note = 'x'.repeat(8 * 1024 * 1024);
    vi.spyOn(R2WorkspaceStore.prototype, 'read').mockResolvedValueOnce({ ...current, snapshot: large, revision: large.revisionId });
    await api(download, 'POST', undefined, 413);
  });

  it('rejects unauthenticated, forged, stale, unconfirmed and corrupt undo requests', async () => {
    const { api, env, bucket, revision, store } = await setup();
    const reads = vi.spyOn(bucket, 'get');
    for (const endpoint of [status, undo]) {
      const response = await worker.fetch(new Request('https://app.example' + endpoint, { method: endpoint === status ? 'GET' : 'POST' }), env);
      expect(response.status).toBe(401);
    }
    expect(reads).not.toHaveBeenCalled();
    await api(undo, 'POST', {}, 404);
    const saved = await api('/api/file', 'PUT', { path: template, content: '{}', expectedRevision: revision });
    await api(undo, 'POST', { revision }, 400);
    await api(undo, 'POST', { expectedRevision: saved.revision }, 400);
    await api(undo, 'POST', confirm(revision), 409);
    const key = r2ObjectKeys.revision('primary', revision);
    const old = (await bucket.get(key))!;
    await bucket.put(key, (await old.text()) + ' ', { customMetadata: { ...old.customMetadata, contentHash: 'a'.repeat(64) } });
    await api(undo, 'POST', {}, 422);
    bucket.forceDelete(key);
    await api(undo, 'POST', confirm(saved.revision), 422);
    expect((await store.read('primary')).revision).toBe(saved.revision);
  });

  it('undoes only the last edit across no-op saves, manual refresh, Cron and token reset', async () => {
    const { api, bind, source, cron, store, request, bucket } = await setup();
    const bound = await bind();
    const write = (expectedRevision: string, value: number) => api('/api/file', 'PUT', {
      path: template, content: JSON.stringify({ value }), expectedRevision,
    });
    const first = await write(bound.revision, 1);
    const second = await write(first.revision, 2);
    await api(download, 'POST');
    const noop = await write(second.revision, 2);
    expect(noop.revision).toBe(second.revision);
    expect((await api(status)).revision).toBe(second.revision);
    source.body = 'http://proxy.example:8080#manual';
    await api(base + '/refresh', 'POST', { path, expectedRevision: noop.revision });
    source.body = 'http://proxy.example:8080#latest';
    await cron(25);
    const latest = await store.read('primary');
    const reset = await api('/api/subscription-token/reset', 'POST', confirm(latest.revision));
    expect((await store.read('primary')).undo?.undoRevision).toBe(first.revision);
    const preview = await api(undo, 'POST', {});
    expect(preview.changes).toMatchObject([{ name: 'home', before: expect.stringContaining('2'), after: expect.stringContaining('1') }]);
    expect(preview.stale).toBe(false);
    expect(preview.undoAt).toBe(latest.undo?.undoAt);
    await api(undo, 'POST', confirm(latest.revision), 409);
    const result = await api(undo, 'POST', confirm(reset.revision));
    const restored = await store.read('primary');
    expect(restored.snapshot.assets.templates.home.content).toEqual({ value: 1 });
    expect(restored.snapshot.assets.nodes.test.content).toMatchObject({ outbounds: [{ tag: 'latest' }] });
    expect(restored.snapshot.settings.tokenVersion).toBe(latest.snapshot.settings.tokenVersion + 1);
    expect(restored.undo?.undoRevision).toBe(reset.revision);
    const retention = new R2RetentionService(bucket, () => new Date(Date.now() + 2 * 86400000));
    await retention.pruneWorkspace('primary');
    expect((await bucket.list({ prefix: r2ObjectKeys.revisionPrefix('primary') })).objects).toHaveLength(2);
    await api(undo, 'POST', confirm(result.revision));
    expect((await store.read('primary')).snapshot.assets.templates.home.content).toEqual({ value: 2 });
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('reverts manual edits, sorting, and full and partial restores one step at a time', async () => {
    const { api, revision, store } = await setup();
    const write = (name: string, expectedRevision: string) => api('/api/file', 'PUT', {
      path: 'sing-sub/nodes/' + name + '.json', expectedRevision, content: '{"outbounds":[]}',
    });
    const a = await write('a', revision);
    const b = await write('b', a.revision);
    const ordered = await api('/api/metadata', 'PUT', {
      operation: 'order', kind: 'nodes', paths: ['sing-sub/nodes/b.json', 'sing-sub/nodes/a.json'], expectedRevision: b.revision,
    });
    expect((await api(undo, 'POST', {})).changes.map((item: { name: string }) => item.name)).toEqual(['a', 'b']);
    const moved = await api(undo, 'POST', confirm(ordered.revision));
    const input = formatBackup({ sourceRevision: moved.revision, modules: ['configs'], entries: [
      { section: 'Configs', name: 'home', note: 'original', content: { nodes: ['b'] } },
    ] });
    const partial = await api('/api/backup/restore', 'POST', { text: input, ...confirm(moved.revision) });
    expect((await api(undo, 'POST', {})).changes).toMatchObject([{ name: 'home', action: 'delete' }]);
    const removed = await api(undo, 'POST', confirm(partial.revision));
    const full = await api('/api/backup/restore', 'POST', {
      text: formatBackup({ sourceRevision: removed.revision, entries: [] }), ...confirm(removed.revision),
    });
    expect((await api(undo, 'POST', {})).changes).toMatchObject([{ action: 'add' }, { action: 'add' }]);
    await api(undo, 'POST', confirm(full.revision));
    expect(Object.keys((await store.read('primary')).snapshot.assets.nodes)).toEqual(['a', 'b']);
  });

  it('avoids decrypting unrelated sources and blocks undo after the binding was retired', async () => {
    const { api, bind, env, store } = await setup();
    const saved = await bind();
    const added = await api('/api/file', 'PUT', { path: template, expectedRevision: saved.revision, content: '{}' });
    env.SUBSCRIPTION_SIGNING_SECRET = secret + '-changed';
    expect((await api(undo, 'POST', {})).changes).toMatchObject([{ action: 'delete', name: 'home' }]);
    const rolled = await api(undo, 'POST', confirm(added.revision));
    env.SUBSCRIPTION_SIGNING_SECRET = secret;
    const deleted = await api('/api/file?path=' + path + '&expectedRevision=' + rolled.revision, 'DELETE');
    expect((await api(undo, 'POST', {})).issues).toMatchObject([{ code: 'credential', node: 'test' }]);
    await api(undo, 'POST', confirm(deleted.revision), 400);
    expect((await store.read('primary')).revision).toBe(deleted.revision);
  });

  it('does not fetch on preview and aborts a prefix rollback on upstream failure', async () => {
    const { api, bind, request, source, store } = await setup();
    const saved = await bind();
    const changed = await api(base, 'PUT', { path, tagPrefix: 'new', expectedRevision: saved.revision });
    expect((await api(undo, 'POST', {})).changes).toMatchObject([{ name: 'test' }]);
    expect(request).toHaveBeenCalledTimes(2);
    source.body = 'empty';
    await api(undo, 'POST', confirm(changed.revision), 422);
    expect((await store.read('primary')).revision).toBe(changed.revision);
  });
});

describe('remote subscriptions', () => {
  it('returns only the URL on authenticated single-node edit and supports rebind after key loss', async () => {
    const { api, bind, env, request, credentials } = await setup();
    const bound = await bind();
    const file = '/api/file?path=' + path;
    const edit = 'https://app.example' + file + '&includeSource=1';
    expect((await worker.fetch(new Request(edit), env)).status).toBe(401);
    const read = async () => {
      const response = await worker.fetch(new Request(edit, { headers: { 'Cf-Access-Jwt-Assertion': await accessAssertion() } }), env);
      expect(response.headers.get('Cache-Control')).toBe('private, no-store');
      const body = await response.text();
      expect(body).not.toContain(userAgent);
      return JSON.parse(body).data.remoteUrl;
    };
    expect(await read()).toBe(url);
    expect(await api(file)).not.toHaveProperty('remoteUrl');
    await api('/api/assets');
    await api('/api/assets/selection', 'POST', { template: '', nodes: [path] });
    const before = await credentials();
    const saved = await api(base, 'PUT', { path, expectedRevision: bound.revision, note: 'test', intervalHours: 72 });
    expect(await credentials()).toBe(before);
    expect(request).toHaveBeenCalledOnce();
    env.SUBSCRIPTION_SIGNING_SECRET = secret + '-changed';
    expect(await read()).toBeNull();
    const replacement = url + '&new=1';
    await api(base, 'PUT', { path, expectedRevision: saved.revision, url: replacement });
    expect(await read()).toBe(replacement);
    expect(await credentials()).not.toContain('never-return');
  });
  it('exports only subscription inputs, previews offline and restores with CAS', async () => {
    const { api, bind, request, store, source, credentials } = await setup();
    const bound = await bind();
    const { text } = await api('/api/backup/download', 'POST');
    expect(text).toContain(url);
    expect(text).toContain(userAgent);
    expect(text).not.toMatch(/proxy.example|bindingId|subscriptionInfo|ciphertext/);
    const preview = (text: string) => api('/api/backup/preview', 'POST', { text });
    const apply = (text: string, expectedRevision: string, status = 200) =>
      api('/api/backup/restore', 'POST', { text, expectedRevision, confirm: true }, status);
    expect((await preview(text)).changes).toEqual([]);
    expect((await apply(text, bound.revision)).revision).toBe(bound.revision);
    const edit = text.replace('"intervalHours": 24', '"intervalHours": 72');
    expect((await preview(edit)).changes).toHaveLength(1);
    const result = await apply(edit, bound.revision);
    expect(result.revision).not.toBe(bound.revision);
    expect(request).toHaveBeenCalledOnce();
    await apply(text, bound.revision, 409);
    await apply('invalid', result.revision, 400);
    const next = edit.replace('never-return', 'other-secret');
    const before = await credentials();
    expect((await preview(next)).stale).toBe(true);
    expect(request).toHaveBeenCalledOnce();
    source.body = 'empty';
    await apply(next, result.revision, 422);
    expect((await store.read('primary')).revision).toBe(result.revision);
    expect(await credentials()).toBe(before);
    source.body = 'http://other.example:8080#Other';
    const saved = await apply(next, result.revision);
    expect(saved.revision).not.toBe(result.revision);
    expect(await credentials()).not.toContain('other-secret');
    expect((await api('/api/backup/download', 'POST')).text).toContain('other-secret');
  });
  it('counts retained automatic nodes when previewing and restoring templates', async () => {
    const { api, bind } = await setup();
    const { revision } = await bind();
    const templates = Array.from({ length: 10 }, (_, i) => ({
      type: 'remote', name: 'tpl' + i, content: { url, intervalHours: 24 },
    }));
    const input = { version: 3, sourceRevision: revision, modules: ['templates'], templates };
    const text = JSON.stringify(input);
    expect((await api('/api/backup/preview', 'POST', { text })).issues).toEqual([{ line: 1, code: 'limit' }]);
    await api('/api/backup/restore', 'POST', { text, expectedRevision: revision, confirm: true }, 400);
    templates[0].content.intervalHours = 0;
    expect((await api('/api/backup/preview', 'POST', { text: JSON.stringify(input) })).issues).toEqual([]);
  });
  it('scopes downloads, validates both directions of references and preserves untouched nodes', async () => {
    const { api, bind, store, request, bucket } = await setup();
    const bound = await bind();
    const before = (await store.read('primary')).snapshot;
    const get = vi.spyOn(bucket, 'get');
    const download = (modules: string[], status = 200) => api('/api/backup/download', 'POST', { modules }, status);
    for (const modules of [[], ['other'], ['configs', 'configs']]) await download(modules, 400);
    const { text } = await download(['templates']);
    expect(text).not.toMatch(/Subscriptions|Nodes|never-return|private-agent/);
    const preview = (input: string) => api('/api/backup/preview', 'POST', { text: input });
    const restore = (input: string, expectedRevision: string, status = 200) =>
      api('/api/backup/restore', 'POST', { text: input, expectedRevision, confirm: true }, status);
    const data = parseBackup(text).data;
    data.entries.push({ section: 'Templates', name: 'base', note: '', content: {
      outbounds: [{ type: 'selector', tag: 'proxy', outbounds: [] }],
    } });
    const template = formatBackup(data);
    expect(await preview(template)).toMatchObject({ issues: [], changes: [{ name: 'base', action: 'add' }] });
    const saved = await restore(template, bound.revision);
    const config = formatBackup({ sourceRevision: saved.revision, modules: ['configs'], entries: [
      { section: 'Configs', name: 'home', note: '', content: { template: 'base', nodes: ['test'],
        rules: [{ group: 'proxy', filters: [] }], inboundRules: [] } },
    ] });
    expect((await preview(config.replace('"test"', '"missing"'))).issues[0].code).toBe('reference');
    expect((await preview(config)).issues).toEqual([]);
    const current = await restore(config, saved.revision);
    expect((await preview(text)).issues).toEqual([{ code: 'reference', profile: 'home', line: 0 }]);
    await restore(text, current.revision, 400);
    const after = (await store.read('primary')).snapshot;
    expect(after.assets.nodes).toEqual(before.assets.nodes);
    expect(after.metadata.entities[path]).toEqual(before.metadata.entities[path]);
    expect(after.profiles[0].name).toBe('home');
    expect(get.mock.calls.some(([key]) => key === r2ObjectKeys.privateCredentials('primary'))).toBe(false);
    expect(request).toHaveBeenCalledOnce();
    const empty = formatBackup({ modules: ['configs'], sourceRevision: current.revision, entries: [] });
    expect((await preview(empty)).changes).toMatchObject([{ action: 'delete', name: 'home' }]);
    await restore(empty, current.revision);
    const cleared = (await store.read('primary')).snapshot;
    expect(cleared.profiles).toEqual([]);
    expect(cleared.assets).toEqual(after.assets);
  });

  it('keeps the Cron revision and removes only staged credentials on a restore race', async () => {
    const { api, bind, request, store, source, credentials, cron } = await setup();
    const bound = await bind();
    const original = await credentials();
    const file = await api('/api/backup/download', 'POST');
    const text = file.text.replace('never-return', 'different');
    const preview = await api('/api/backup/preview', 'POST', { text });
    expect(preview.revision).toBe(bound.revision);
    source.body = 'http://proxy.example:8080#cron';
    request.mockImplementationOnce(async () => {
      await cron(25);
      return new Response('http://proxy.example:8080#restore');
    });
    await api('/api/backup/restore', 'POST', { text, expectedRevision: preview.revision, confirm: true }, 409);
    const { snapshot } = await store.read('primary');
    expect(snapshot.previousRevisionId).toBe(bound.revision);
    expect(snapshot.assets.nodes.test.content).toMatchObject({ outbounds: [{ tag: 'cron' }] });
    expect(JSON.parse((await credentials())!).remoteSubscriptions).toEqual(JSON.parse(original!).remoteSubscriptions);
    expect((await api('/api/backup/download', 'POST')).text).toContain(url);
  });

  it('rebuilds a subscription on a fresh instance in a single revision', async () => {
    const original = await setup();
    const bound = await original.bind();
    const initial = await original.api('/api/backup/download', 'POST');
    const { data } = parseBackup(initial.text);
    data.entries.push(
      { section: 'Nodes', name: 'manual', note: 'local', content: { outbounds: [{ type: 'direct', tag: 'direct' }] } },
      { section: 'Templates', name: 'base', note: '', content: { outbounds: [{ type: 'selector', tag: 'proxy', outbounds: [] }] } },
      { section: 'Configs', name: 'home', note: 'keep', content: { template: 'base', nodes: ['manual', 'test'],
        rules: [{ group: 'proxy', filters: [] }], inboundRules: [] } },
    );
    data.entries.unshift(data.entries.splice(1, 1)[0]);
    const source = await original.api('/api/backup/restore', 'POST', {
      text: formatBackup(data), expectedRevision: bound.revision, confirm: true,
    });
    const { text } = await original.api('/api/backup/download', 'POST');
    const target = await setup();
    target.env.SUBSCRIPTION_SIGNING_SECRET = secret + '-different';
    const preview = await target.api('/api/backup/preview', 'POST', { text });
    expect(preview).toMatchObject({ stale: true, issues: [], revision: target.revision });
    expect(target.request).not.toHaveBeenCalled();
    const saved = await target.api('/api/backup/restore', 'POST', { text, expectedRevision: preview.revision, confirm: true });
    expect(target.request).toHaveBeenCalledOnce();
    expect((await target.store.read('primary')).snapshot.previousRevisionId).toBe(target.revision);
    expect(await target.credentials()).not.toContain(url);
    const copy = await target.api('/api/backup/download', 'POST');
    expect(copy.text).toBe(text.replace(source.revision, saved.revision));
    const before = (await target.store.read('primary')).snapshot;
    const nodes = parseBackup((await target.api('/api/backup/download', 'POST', { modules: ['nodes'] })).text).data;
    expect(nodes.entries.map(entry => entry.name)).toEqual(['manual', 'test']);
    nodes.entries.reverse();
    const moved = formatBackup(nodes);
    const changes = await target.api('/api/backup/preview', 'POST', { text: moved });
    expect(changes.changes).toMatchObject([{ action: 'modify', name: 'test' }, { action: 'modify', name: 'manual' }]);
    await target.api('/api/backup/restore', 'POST', { text: moved, expectedRevision: saved.revision, confirm: true });
    const after = (await target.store.read('primary')).snapshot;
    expect(after.profiles).toEqual(before.profiles);
    expect(after.metadata.entities[path]).toEqual({ ...before.metadata.entities[path], order: 0 });
    expect(target.request).toHaveBeenCalledOnce();
  });

  it('reads a template and ten node sets in order in one authenticated snapshot', async () => {
    const { api, bucket, revision } = await setup();
    const route = '/api/assets/selection';
    const template = 'sing-sub/templates/main.json';
    const nodes = Array.from({ length: 10 }, (_, index) => 'sing-sub/nodes/edge' + index + '.json');
    let expectedRevision = revision;
    for (const item of [template, ...nodes]) {
      const content = JSON.stringify({ outbounds: [{ type: 'http', tag: 'same', server: item }] });
      expectedRevision = (await api('/api/file', 'PUT', { path: item, expectedRevision, content })).revision;
    }
    const reads = vi.spyOn(bucket, 'get');
    const result = await api(route, 'POST', { template, nodes: nodes.reverse() });
    expect(reads).toHaveBeenCalledTimes(2);
    expect(result.revision).toBe(expectedRevision);
    expect(result.template.outbounds[0].server).toBe(template);
    expect(result.nodes.map((set: { outbounds: { server: string }[] }) => set.outbounds[0].server)).toEqual(nodes);
    expect(await api(route, 'POST', { template: '', nodes: [] })).toEqual({ revision: expectedRevision, template: null, nodes: [] });
    await api(route, 'POST', { template, nodes: [path] }, 404);
    await api(route, 'POST', { template, nodes: [template] }, 400);
    await api(route, 'POST', { template: '../main.json', nodes }, 400);
  });
  it.each(['delete', 'detach', 'replace', 'rename'])('retries failed cleanup after %s without deleting the new binding', async operation => {
    const { api, bucket, bind, store, cron, credentials } = await setup();
    const { revision } = await bind();
    await api(base + '/refresh', 'POST', { path, expectedRevision: revision });
    const vault = new R2PrivateMetadataStore(bucket, secret);
    const [oldId] = Object.keys(await vault.observations('primary'));
    expect(oldId).toBeTruthy();
    const put = bucket.put.bind(bucket);
    const write = vi.spyOn(bucket, 'put').mockImplementation((key, body, options) =>
      key === r2ObjectKeys.privateCredentials('primary') && !String(body).includes(oldId)
        ? Promise.resolve(null) : put(key, body, options));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const next = 'sing-sub/nodes/changed.json';
    const result = operation === 'delete'
      ? await api('/api/file?path=' + path + '&expectedRevision=' + revision, 'DELETE')
      : operation === 'detach' ? await api(base, 'DELETE', { path, expectedRevision: revision })
      : operation === 'rename' ? await api(base, 'PUT', { path: next, oldPath: path, expectedRevision: revision })
      : await bind(revision);
    expect((await store.read('primary')).revision).toBe(result.revision);
    expect(result.revision).not.toBe(revision);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('deferred'));
    expect(await credentials()).toContain(oldId);
    write.mockRestore();
    const rebound = await bind(result.revision);
    await cron(1);
    await cron(2);
    expect(await credentials()).not.toContain(oldId);
    expect(await vault.observations('primary')).not.toHaveProperty(oldId);
    expect((await store.read('primary')).revision).toBe(rebound.revision);
    await api(base + '/preview', 'POST', { path });
    if (operation === 'rename') await api(base + '/preview', 'POST', { path: next });
  });

  it('recognizes a committed head after losing its response', async () => {
    const { bucket, bind, store, api } = await setup();
    const put = bucket.put.bind(bucket);
    vi.spyOn(bucket, 'put').mockImplementation(async (key, body, options) => {
      const result = await put(key, body, options);
      if (key === r2ObjectKeys.head('primary')) throw new Error('lost response');
      return result;
    });
    const saved = await bind();
    expect((await store.read('primary')).revision).toBe(saved.revision);
    await api(base + '/preview', 'POST', { path });
  });

  it('reads one head and one snapshot for each asset save and binding', async () => {
    const { api, bucket, revision, bind } = await setup();
    const reads = vi.spyOn(bucket, 'get');
    const check = (privateReads: number) => {
      const keys = reads.mock.calls.map(([key]) => key);
      expect(keys.filter(key => key === r2ObjectKeys.head('primary'))).toHaveLength(1);
      expect(keys.filter(key => key.includes('/revisions/'))).toHaveLength(1);
      expect(keys.filter(key => key.includes('/private/'))).toHaveLength(privateReads);
      reads.mockClear();
    };
    const node = await api('/api/file', 'PUT', { path, expectedRevision: revision, content: '{}' });
    check(0);
    const template = await api('/api/file', 'PUT', { path: path.replace('/nodes/', '/templates/'), expectedRevision: node.revision, content: '{}' });
    check(0);
    await bind(template.revision);
    check(1);
  });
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
    await api('/api/file', 'PUT', { path, expectedRevision: bound.revision, content: '{"outbounds":[]}' }, 400);
    const encrypted = await credentials();
    expect(encrypted).toContain('ciphertext');
    expect(encrypted).not.toContain('never-return');
    expect(encrypted).not.toContain(userAgent);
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

  it('permits recovery and deletion after key rotation', async () => {
    const { api, bind, env, credentials } = await setup();
    const bound = await bind();
    env.SUBSCRIPTION_SIGNING_SECRET = secret + '-rotated';
    expect((await api(base + '/refresh', 'POST', { path, expectedRevision: bound.revision }, 422)).code).toBe('REMOTE_CREDENTIAL');
    const replaced = await bind(bound.revision);
    await api('/api/file?path=' + path + '&expectedRevision=' + replaced.revision, 'DELETE');
    expect(await credentials()).not.toContain(path);
  });

  it('rejects stale writes, rolls back only the staged credential and binds ciphertext to the path', async () => {
    const { api, bind, revision, credentials, bucket, request } = await setup();
    const saved = await bind();
    const old = await credentials();
    await api(base, 'PUT', { expectedRevision: revision, path, url }, 409);
    expect(request).toHaveBeenCalledTimes(1);
    vi.spyOn(R2WorkspaceStore.prototype, 'publish').mockRejectedValueOnce(new WorkspaceConflictError('a', 'b'));
    await api(base, 'PUT', { expectedRevision: saved.revision, path, url }, 409);
    expect(JSON.parse((await credentials())!).remoteSubscriptions).toEqual(JSON.parse(old!).remoteSubscriptions);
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

  it('manages remote sing-box templates, enforces content lock, shares backup v3 metadata, and prunes orphan checks', async () => {
    const { api, env, source, store, bucket, credentials, revision, cron, request } = await setup();
    const tplPath = 'sing-sub/templates/home.json';
    const fullTemplate = {
      $schema: 'https://sing-box.sagernet.org/schema.json',
      log: { level: 'warn', timestamp: true },
      dns: {
        servers: [{ tag: 'dns-direct', type: 'https', server: '223.5.5.5' }],
        optimistic: { enabled: true, timeout: '5m' },
      },
      outbounds: [
        { type: 'direct', tag: 'DR' },
        { type: 'selector', tag: 'MR', outbounds: ['DR'] },
      ],
      route: {
        rule_set: [{ type: 'remote', tag: ['geosite-cn', 'geosite-google'], url: 'https://example.org/{tag}.srs' }],
        final: 'MR',
      },
      http_clients: [{ tag: 'rule-download', detour: 'MR' }],
    };

    // Preview rejects invalid JSON / non-sing-box object with REMOTE_INVALID
    source.body = '{}';
    expect((await api(base + '/preview', 'POST', { kind: 'templates', url }, 422)).code).toBe('REMOTE_INVALID');
    source.body = '{"outbounds":[{"type":"direct","tag":"DR","note":"bad"}]}';
    expect((await api(base + '/preview', 'POST', { kind: 'templates', url }, 422)).code).toBe('REMOTE_INVALID');

    // Accepts full sing-box 1.14 JSON verbatim
    source.body = '\uFEFF' + JSON.stringify(fullTemplate);
    expect((await api(base + '/preview', 'POST', { kind: 'templates', url })).content).toEqual(fullTemplate);
    expect((await api(base + '/preview', 'POST', { kind: 'templates', rawText: '{}' }, 400)).code).toBe('VALIDATION_FAILED');
    expect((await api(base + '/preview', 'POST', { kind: 'templates', url, tagPrefix: 'X-' }, 400)).code).toBe('VALIDATION_FAILED');

    // Bind remote template
    const bound = await api(base, 'PUT', { path: tplPath, expectedRevision: revision, url, userAgent, intervalHours: 24 });
    const fileRes = await worker.fetch(new Request(
      'https://app.example/api/file?path=' + encodeURIComponent(tplPath) + '&includeSource=1',
      { headers: { 'Cf-Access-Jwt-Assertion': await accessAssertion() } },
    ), env);
    expect(fileRes.status).toBe(200);
    const file = (await fileRes.json() as { data: { remoteUrl: string; content: string } }).data;
    expect(file.remoteUrl).toBe(url);
    expect(JSON.parse(file.content)).toEqual(fullTemplate);

    // Direct PUT /api/file locks remote template content and preserves metadata.editor
    await api('/api/file', 'PUT', {
      path: tplPath, expectedRevision: bound.revision, content: JSON.stringify({ log: { level: 'debug' } }),
    }, 400);
    const noteUpdated = await api('/api/file', 'PUT', {
      path: tplPath, expectedRevision: bound.revision, content: JSON.stringify(fullTemplate),
      metadata: { note: 'kept' },
    });
    const afterNote = (await store.read('primary')).snapshot;
    expect(afterNote.metadata.entities[tplPath].editor?.remoteSubscription?.bindingId).toBeDefined();
    expect(afterNote.metadata.entities[tplPath].note).toBe('kept');

    // Manual refresh: unchanged produces no new revision; changed produces new revision
    const same = await api(base + '/refresh', 'POST', { path: tplPath, expectedRevision: noteUpdated.revision });
    expect(same.revision).toBe(noteUpdated.revision);
    const updatedTemplate = { ...fullTemplate, log: { level: 'info', timestamp: true } };
    source.body = JSON.stringify(updatedTemplate);
    const refreshed = await api(base + '/refresh', 'POST', { path: tplPath, expectedRevision: same.revision });
    expect(refreshed.revision).not.toBe(same.revision);
    expect((await store.read('primary')).snapshot.assets.templates.home.content).toEqual(updatedTemplate);

    // Backup JSON v3 exports metadata only (no template body)
    const exported = await api('/api/backup/download', 'POST', { modules: ['templates'] });
    const exportedJson = JSON.parse(exported.text);
    expect(exportedJson.templates).toEqual([
      { type: 'remote', name: 'home', note: 'kept', content: { url, userAgent, intervalHours: 24 } },
    ]);

    // Cron refreshes remote template and prunes orphan remote-checks entries
    const orphanId = crypto.randomUUID();
    await bucket.put(r2ObjectKeys.remoteChecks('primary'), JSON.stringify({
      [orphanId]: {
        bindingId: orphanId, intervalHours: 24, host: 'old.example',
        lastCheckedAt: new Date().toISOString(), lastStatus: 'ok',
      },
    }));
    const cronTemplate = { ...fullTemplate, log: { level: 'error', timestamp: true } };
    source.body = JSON.stringify(cronTemplate);
    request.mockClear();
    await cron(25);
    expect(request).toHaveBeenCalledOnce();
    const afterCron = await store.read('primary');
    expect(afterCron.snapshot.assets.templates.home.content).toEqual(cronTemplate);
    const checks = JSON.parse((await (await bucket.get(r2ObjectKeys.remoteChecks('primary')))!.text()));
    expect(checks).not.toHaveProperty(orphanId);

    // Detach back to local template clears binding and credentials
    const detached = await api(base, 'DELETE', { path: tplPath, expectedRevision: afterCron.revision });
    expect((await store.read('primary')).snapshot.metadata.entities[tplPath].editor).toBeUndefined();
    expect(await credentials()).not.toContain(tplPath);

    // Enforce 2 MiB asset body limit on PUT /api/file
    const oversized = JSON.stringify({ log: { pad: 'x'.repeat(2 * 1024 * 1024) } });
    await api('/api/file', 'PUT', { path: 'sing-sub/templates/big.json', expectedRevision: detached.revision, content: oversized }, 413);
  });
});
