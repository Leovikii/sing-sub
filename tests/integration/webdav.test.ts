import { afterEach, expect, it, vi } from 'vitest';
import { backupLimit, formatBackup } from '../../shared/backup';
import worker from '../../worker';
import type { Env } from '../../worker/types';
import { runDav } from '../../worker/routes/webdav';
import { accessAssertion, accessBindings, stubAccessKeys } from '../fakes/cloudflare-access';
import { InMemoryR2Bucket } from '../fakes/in-memory-r2-bucket';
import { r2ObjectKeys } from '../../worker/infrastructure/r2/r2-object-keys';

const directory = 'https://dav.example/path/';
const folder = directory + 'sing-sub/';
const endpoint = '/api/backup/webdav';
const key = r2ObjectKeys.webdav('primary');
const credentials = { username: 'fixture', password: 'secret-value', directory };
const connect = { action: 'connect', version: '', ...credentials };
const empty = formatBackup({ sourceRevision: 'other', entries: [] });
const file = 'sing-sub.md';

async function setup() {
  const bucket = new InMemoryR2Bucket();
  const env = { WORKSPACE_BUCKET: bucket, SUBSCRIPTION_SIGNING_SECRET: 'x'.repeat(32), ...accessBindings } as unknown as Env;
  const files = new Map<string, { text: string; tag: string }>();
  const change = (text: string, name = file) => files.set(name, { text, tag: '"' + crypto.randomUUID() + '"' });
  const calls: string[] = [];
  let dns = 0;
  const requests: string[] = [];
  const remote = { exists: true, fail: 0, locked: false, cleanupFailed: false, replaceProbe: false, refresh: 0,
    get: () => {}, xml: (text: string) => text, ignore: '', weak: false, omit: false, noReceipt: false, lost: false, after: async () => {} };
  stubAccessKeys(async (input, init) => {
    const url = String(input);
    if (url.startsWith('https://cloudflare-dns.com/')) {
      dns++;
      return Response.json({ Status: 0, Answer: [{ type: 1, data: '1.1.1.1' }] });
    }
    expect(url.startsWith(folder)).toBe(true);
    const name = url.slice(folder.length);
    const method = init!.method!;
    const headers = new Headers(init!.headers);
    expect(init!.redirect).toBe('manual');
    expect(headers.get('Authorization')).toBe('Basic ' + btoa('fixture:secret-value'));
    requests.push(method);
    if (name === file) calls.push(method);
    if (remote.fail) return new Response(null, { status: remote.fail });
    const before = files.get(name);
    if (method === 'MKCOL') {
      remote.exists = true;
      return new Response(null, { status: 201 });
    }
    if (method === 'PROPFIND') {
      expect(headers.get('Depth')).toBe('0');
      expect(init?.body).toContain(name ? 'getetag' : 'resourcetype');
      if (!remote.exists || (name && !before)) return new Response(null, { status: 404 });
      const prop = !name ? '<D:resourcetype><D:collection/></D:resourcetype>' :
        remote.omit ? '' : '<D:getetag>' + (remote.weak ? 'W/' : '') + before?.tag.replaceAll('"', '&quot;') + '</D:getetag>';
      const xml = '<D:multistatus xmlns:D="DAV:"><D:response><D:href>' + new URL(url).pathname +
        '</D:href><D:propstat><D:prop>' + prop + '</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>';
      return new Response(remote.xml(xml), { status: 207 });
    }
    if (method === 'GET') {
      if (!before) return new Response(null, { status: 404 });
      if (name === file) {
        if (remote.refresh > 0) { remote.refresh--; change(before.text); }
        remote.get();
      } else if (remote.replaceProbe) return new Response('not our file');
      return new Response(before.text);
    }
    if (remote.ignore !== 'match' && headers.has('If-Match') && headers.get('If-Match') !== before?.tag ||
        remote.ignore !== 'create' && headers.has('If-None-Match') && before) return new Response(null, { status: 412 });
    if (method === 'DELETE') {
      expect(name).toMatch(/^sing-sub-test-/);
      expect(headers.get('If-Match')).toBe(before?.tag);
      if (remote.cleanupFailed) return new Response(null, { status: 403 });
      files.delete(name);
      return new Response(null, { status: 204 });
    }
    if (method === 'PUT') {
      if (name === file && remote.locked) return new Response(null, { status: 423 });
      expect(before ? headers.get('If-Match') : headers.get('If-None-Match')).toBe(before?.tag ?? '*');
      change(String(init!.body), name);
      if (name === file) {
        await remote.after();
        if (remote.lost) throw new Error('secret-value');
      }
    }
    const data = files.get(name);
    if (!data) return new Response(null, { status: 404 });
    return new Response(null, { status: before ? 204 : 201, headers: remote.noReceipt ? {} : { ETag: data.tag } });
  });
  const headers = { 'Cf-Access-Jwt-Assertion': await accessAssertion() };
  async function api(body?: object, status = 200, path = endpoint, method = body ? 'POST' : 'GET') {
    const response = await worker.fetch(new Request('https://app.example' + path, { headers, method, body: JSON.stringify(body) }), env);
    const text = await response.text();
    expect(response.status).toBe(status);
    if (path === endpoint) expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(text).not.toContain('secret-value');
    return JSON.parse(text).data;
  }
  const { revision } = await api(undefined, 200, '/api/bootstrap');
  const edit = (expectedRevision = revision) => api({ expectedRevision, path: 'sing-sub/templates/test.json', content: '{}' }, 200, '/api/file', 'PUT');
  const cron = () => worker.scheduled({ cron: '17 3 * * *' } as ScheduledController, env);
  const act = async (action: string) => {
    const status = await api();
    return api({ action, version: status.version, ...(['pull', 'overwrite'].includes(action) ?
      { expectedRevision: status.revision, confirm: true } : {}) });
  };
  return { api, edit, requests, revision, act, cron, change, files, calls, remote, bucket, env, dns: () => dns };
}
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('rejects unauthorized and cross-origin writes and invalid targets without contacting DAV', async () => {
  const { api, env, dns } = await setup();
  for (const origin of ['', 'https://other.example']) {
    const res = await worker.fetch(new Request('https://app.example' + endpoint, {
      method: 'POST', headers: { Origin: origin }, body: JSON.stringify(connect),
    }), env);
    expect(res.status).toBe(origin ? 403 : 401);
  }
  for (const directory of ['http://dav.example', 'https://user@dav.example', 'https://127.0.0.1', 'https://dav.example/?token=x']) {
    expect(await api({ ...connect, directory })).toEqual({ failure: 'invalid' });
  }
  expect(dns()).toBe(0);
});

it.each([{ weak: true }, { omit: true }, { ignore: 'match' }, { ignore: 'create' }, { fail: 302 }])(
  'rejects unsafe servers before touching the backup %o', async options => {
    const { api, remote, calls } = await setup();
    Object.assign(remote, options);
    expect(await api(connect)).toEqual({ failure: remote.weak || remote.omit ? 'cleanup' : 'unsupported' });
    expect((await api()).state).toBe('off');
    expect(calls).toEqual([]);
  });

it('creates once, checks only PROPFIND when unchanged and pushes the actual exported revision', async () => {
  const { api, edit, cron, calls, files, bucket, env, dns } = await setup();
  const read = vi.spyOn(bucket, 'get');
  const write = vi.spyOn(bucket, 'put');
  await runDav(env, 'cron');
  expect(read.mock.calls).toEqual([[key]]);
  expect(dns()).toBe(0);
  await api(connect);
  const state = await api();
  expect(state.state).toBe('current');
  expect(await (await bucket.get(key))!.text()).not.toMatch(/secret-value|fixture|Basic/);
  expect(files.get(file)?.text).not.toContain('secret-value');
  expect(calls).toEqual(['PROPFIND', 'PUT']);
  read.mockClear();
  write.mockClear();
  await runDav(env, 'cron');
  expect(read.mock.calls).toEqual([[key], [r2ObjectKeys.head('primary')]]);
  expect(write).not.toHaveBeenCalled();
  expect(dns()).toBe(4);
  expect(await api()).toEqual(state);
  const next = await edit();
  expect((await api()).state).toBe('pending');
  await cron();
  expect(calls).toEqual(['PROPFIND', 'PUT', 'PROPFIND', 'PROPFIND', 'PUT']);
  expect(files.get(file)?.text).toContain(next.revision);
  expect((await api(undefined, 200, '/api/backup/status')).exportedAt).toBeUndefined();
});

it('requires review on both sides, rejects stale confirmation, pulls and undoes', async () => {
  const { api, act, change, edit, cron, calls, files } = await setup();
  change(empty);
  await api(connect);
  const first = await api();
  expect(first.state).toBe('changed');
  await cron();
  expect(calls).toEqual(['PROPFIND']);
  expect((await act('preview')).preview.changes).toEqual([]);
  await act('pull');
  expect((await api()).revision).toBe(first.revision);
  change(empty);
  await edit();
  await act('sync');
  const review = await api();
  expect((await act('preview')).preview.changes[0].action).toBe('delete');
  const confirm = { version: review.version, action: 'pull', confirm: true, expectedRevision: review.revision };
  await api({ ...confirm, expectedRevision: first.revision }, 409);
  change(empty);
  await api(confirm, 409);
  await act('preview');
  await act('pull');
  const pulled = await api();
  expect(pulled.state).toBe('current');
  await api({ expectedRevision: pulled.revision, confirm: true }, 200, '/api/backup/undo');
  expect((await api()).state).toBe('pending');
  files.delete(file);
  await act('sync');
  await act('sync');
  expect((await api()).state).toBe('missing');
  expect(files.has(file)).toBe(false);
  await api({ ...connect, version: (await api()).version });
  expect((await api()).state).toBe('missing');
  expect(files.has(file)).toBe(false);
  await act('overwrite');
  expect(files.get(file)?.text).toContain('### test');
});

it('never pulls partial, oversized or invalid files', async () => {
  const { api, act, change, calls } = await setup();
  await api(connect);
  for (const body of [formatBackup({ entries: [], modules: ['nodes'], sourceRevision: 'x' }), 'x'.repeat(backupLimit + 1), 'bad']) {
    change(body);
    await act('sync');
    expect(await act('preview')).toEqual({ failure: 'invalid' });
  }
  expect(calls.filter(x => x === 'PUT')).toHaveLength(1);
});

it('retains baseline on transient failures and pauses after uncertain writes or auth failures', async () => {
  const { api, act, remote, edit, calls, cron } = await setup();
  await api(connect);
  await edit();
  remote.fail = 503;
  expect(await act('sync')).toEqual({ failure: 'retry' });
  remote.fail = 0;
  remote.lost = true;
  expect(await act('sync')).toEqual({ failure: 'uncertain' });
  expect((await api()).state).toBe('changed');
  await act('sync');
  expect(calls.filter(x => x === 'PUT')).toHaveLength(2);
  remote.fail = 403;
  expect(await act('sync')).toEqual({ failure: 'auth' });
  calls.length = 0;
  await cron();
  expect(calls).toEqual([]);
});

it('does not revive a disconnected connection when a scheduled upload finishes late', async () => {
  const { api, act, remote, edit, cron } = await setup();
  await api(connect);
  const initial = await api();
  await edit();
  remote.after = async () => { await act('disconnect'); };
  await cron();
  expect((await api()).state).toBe('off');
  await api({ action: 'sync', version: initial.version }, 409);
  remote.after = async () => {};
  await api({ ...connect, version: (await api()).version });
  expect((await api()).state).toBe('changed');
});

it('serializes manual and scheduled uploads, leaving edits made during PUT pending', async () => {
  const { api, act, cron, edit, remote, calls, files } = await setup();
  await api(connect);
  const { revision } = await edit();
  remote.after = async () => {
    await cron();
    await api({ expectedRevision: revision, path: 'sing-sub/templates/second.json', content: '{}' }, 200, '/api/file', 'PUT');
  };
  await act('sync');
  expect(calls).toEqual(['PROPFIND', 'PUT', 'PROPFIND', 'PUT']);
  expect(files.get(file)?.text).toContain(revision);
  expect((await api()).state).toBe('pending');
});

it('keeps a failed upload commit paused and reports a committed pull independently', async () => {
  const { api, act, bucket, edit, remote, change } = await setup();
  await api(connect);
  await edit();
  const put = bucket.put.bind(bucket);
  let fail = false;
  vi.spyOn(bucket, 'put').mockImplementation(async (...args) => {
    if (fail && args[0] === key) {
      fail = false;
      throw new Error('write failed');
    }
    return put(...args);
  });
  remote.after = async () => { fail = true; };
  expect(await act('sync')).toEqual({ failure: 'uncertain' });
  change(empty);
  await act('sync');
  const before = await api();
  await act('preview');
  fail = true;
  expect(await act('pull')).toEqual({ recordFailed: true });
  expect((await api()).revision).not.toBe(before.revision);
  expect((await api()).state).toBe('changed');
});

it('times out a stalled DAV request without clearing the baseline', async () => {
  const { api, env } = await setup();
  await api(connect);
  const before = await api();
  const request = globalThis.fetch;
  const started = Promise.withResolvers<void>();
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    if (!url.startsWith(directory)) return request(url, init);
    started.resolve();
    return new Promise<Response>((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error())));
  });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const pending = runDav(env, 'cron');
    await started.promise;
    await vi.advanceTimersByTimeAsync(10000);
    expect(await pending).toEqual({ failure: 'retry' });
  } finally { vi.useRealTimers(); }
  expect(await api()).toEqual(before);
});

it('does not adopt an unrelated PROPFIND after an upload without a receipt', async () => {
  const { api, act, remote, edit, change, files, cron, calls } = await setup();
  await api(connect);
  const initial = await api();
  await edit();
  remote.noReceipt = true;
  remote.after = async () => { change(empty); };
  expect(await act('sync')).toEqual({ failure: 'uncertain' });
  expect(await api()).toMatchObject({ state: 'changed', syncedAt: initial.syncedAt });
  calls.length = 0;
  await cron();
  expect(calls).toEqual([]);
  expect(files.get(file)?.text).toBe(empty);
});

it('redacts remote node secrets and confirms the observed tag before overwrite', async () => {
  const { api, act, change, files } = await setup();
  const backup = formatBackup({ sourceRevision: 'other', entries: [{
    section: 'Nodes', name: 'Private', note: '', content: { outbounds: [{ type: 'http', tag: 'example', password: 'secret-value' }] },
  }] });
  change(backup);
  await api(connect);
  expect((await act('preview')).preview.changes[0].after).toContain('••••');
  const state = await api();
  change(empty);
  await api({ action: 'overwrite', version: state.version, confirm: true, expectedRevision: state.revision }, 409);
  expect(files.get(file)?.text).toBe(empty);
  await act('overwrite');
  expect(files.get(file)?.text).toContain(state.revision);
});

it.each([directory.slice(0, -1), directory, folder.slice(0, -1), folder])(
  'creates only the dedicated folder and cleans only its probe for %s', async directory => {
    const { api, remote, files, requests } = await setup();
    remote.exists = false;
    await api({ ...connect, directory });
    expect((await api()).directory).toBe(folder);
    expect(requests.slice(0, 3)).toEqual(['PROPFIND', 'MKCOL', 'PROPFIND']);
    expect(requests.filter(x => x === 'DELETE')).toHaveLength(1);
    expect([...files.keys()]).toEqual([file]);
  });

it.each([{ cleanupFailed: true }, { replaceProbe: true }])('reports unsafe probe cleanup %o', async options => {
  const { api, remote, requests, calls } = await setup();
  Object.assign(remote, options);
  expect(await api(connect)).toEqual({ failure: 'cleanup' });
  if (remote.replaceProbe) expect(requests).not.toContain('DELETE');
  expect(calls).toEqual([]);
  expect((await api()).state).toBe('off');
});

it.each([
  (s: string) => s.replace('DAV:', 'other:'),
  (s: string) => s.replace('/path/', '/another/'),
  (s: string) => s.replace('HTTP/1.1 200', 'HTTP/1.1 404'),
  (s: string) => s.replace('<D:collection/>', ''),
  (s: string) => s.replace('</D:href>', '</D:href><D:href>/wrong</D:href>'),
  (s: string) => '<!DOCTYPE multistatus>' + s,
  (s: string) => s.slice(1),
  (s: string) => s + ' '.repeat(65536),
])('rejects invalid Depth 0 metadata before writing', async xml => {
  const { api, remote, requests } = await setup();
  remote.xml = xml;
  expect(await api(connect)).toEqual({ failure: 'unsupported' });
  expect(requests).toEqual(['PROPFIND']);
});

it('aligns a new tag after formatting-only changes without a PUT or workspace write', async () => {
  const { api, act, edit, calls, files, change, bucket, cron } = await setup();
  const { revision } = await edit();
  await api(connect);
  const before = await api();
  const write = vi.spyOn(bucket, 'put');
  change(files.get(file)!.text.replace(revision, 'another').replaceAll('\n', '\r\n'));
  calls.length = 0;
  await act('sync');
  expect(calls).toEqual(['PROPFIND', 'GET', 'PROPFIND']);
  expect(write.mock.calls.map(([path]) => path)).toEqual([key]);
  const next = await api();
  expect(next).toMatchObject({ state: 'current', revision });
  expect(next.version).not.toBe(before.version);
  calls.length = 0;
  await cron();
  expect(calls).toEqual(['PROPFIND']);
  expect((await api()).version).toBe(next.version);
});

it('aligns simultaneous changes if the remote already has the current local data', async () => {
  const { api, cron, edit, change, remote, calls } = await setup();
  await api(connect);
  const { revision } = await edit();
  change(formatBackup({ sourceRevision: 'elsewhere', entries: [
    { section: 'Templates', name: 'test', content: {}, note: '' },
  ] }));
  remote.refresh = 1;
  calls.length = 0;
  await cron();
  expect(calls).toEqual(['PROPFIND', 'GET', 'PROPFIND', 'GET', 'PROPFIND']);
  expect(await api()).toMatchObject({ state: 'current', revision });
});

it('pauses on a different body fetched during the version check', async () => {
  const { api, act, change, remote, calls } = await setup();
  await api(connect);
  change(empty);
  remote.get = () => {
    remote.get = () => {};
    change(formatBackup({ sourceRevision: 'other', entries: [
      { section: 'Templates', name: 'changed', content: {}, note: '' },
    ] }));
  };
  calls.length = 0;
  await act('sync');
  expect(calls).toEqual(['PROPFIND', 'GET', 'PROPFIND', 'GET', 'PROPFIND']);
  expect((await api()).state).toBe('changed');
});

it('bounds reads on unstable tags and never refreshes an approved pull in place', async () => {
  const { api, act, change, remote, calls, revision } = await setup();
  await api(connect);
  change(empty);
  remote.refresh = 2;
  calls.length = 0;
  await act('sync');
  expect(calls.filter(method => method === 'GET')).toHaveLength(2);
  expect((await api()).state).toBe('changed');
  remote.refresh = 1;
  const review = await act('preview');
  expect(review.version).toBe((await api()).version);
  remote.refresh = 1;
  calls.length = 0;
  await api({ action: 'pull', expectedRevision: revision, confirm: true, version: review.version }, 409);
  expect(calls.filter(method => method === 'GET')).toHaveLength(1);
  expect((await api()).revision).toBe(revision);
});

it('rechecks the version after a locked upload, never replays a PUT directly', async () => {
  const { api, act, remote, edit, calls } = await setup();
  await api(connect);
  await edit();
  remote.locked = true;
  calls.length = 0;
  expect(await act('sync')).toEqual({ failure: 'retry' });
  expect((await api()).state).toBe('pending');
  remote.locked = false;
  await act('sync');
  expect(calls).toEqual(['PROPFIND', 'PUT', 'PROPFIND', 'PUT']);
});
