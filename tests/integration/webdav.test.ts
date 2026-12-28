import { afterEach, expect, it, vi } from 'vitest';
import { backupLimit, formatBackup } from '../../shared/backup';
import worker from '../../worker';
import type { Env } from '../../worker/types';
import { davClient } from '../../worker/infrastructure/webdav';
import type { Connector } from '../../worker/infrastructure/subscription/socket-http';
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
const file = 'sing-sub.json';

async function setup(baseDir = directory) {
  const targetFolder = baseDir.endsWith('/sing-sub/') ? baseDir : baseDir.replace(/\/+$/, '') + '/sing-sub/';
  const bucket = new InMemoryR2Bucket();
  const env = { WORKSPACE_BUCKET: bucket, SUBSCRIPTION_SIGNING_SECRET: 'x'.repeat(32), ...accessBindings } as unknown as Env;
  const files = new Map<string, string>();
  const change = (text: string, name = file) => files.set(name, text);
  const calls: string[] = [];
  let dns = 0;
  const requests: string[] = [];
  const remote = {
    exists: true, fail: 0, mkcolStatus: 201, locked: false, cleanupFailed: false,
    replaceProbe: false, alterAfterPut: undefined as (() => void) | undefined,
    afterFirstGet: undefined as (() => void) | undefined,
    getRedirect: undefined as ((name: string) => { status?: number; location: string } | undefined) | undefined,
    putStatus: undefined as number | undefined,
    xml: (text: string) => text, lost: false, after: async () => {},
  };
  const signedHeaders: Array<string | null> = [];
  stubAccessKeys(async (input, init) => {
    const url = String(input);
    if (url.startsWith('https://cloudflare-dns.com/')) {
      dns++;
      return Response.json({ Status: 0, Answer: [{ type: 1, data: '1.1.1.1' }] });
    }
    if (url.startsWith('https://storage.example/')) {
      const headers = new Headers(init?.headers);
      signedHeaders.push(headers.get('Authorization'));
      const signedName = new URL(url).pathname.slice(1);
      const body = files.get(signedName);
      if (body === undefined) return new Response(null, { status: 404 });
      return new Response(body, { status: 200 });
    }
    if (url.startsWith('https://loop.example/')) {
      return new Response(null, { status: 302, headers: { Location: 'https://loop.example/next' } });
    }
    expect(url.startsWith(targetFolder)).toBe(true);
    const name = url.slice(targetFolder.length);
    const method = init!.method!;
    const headers = new Headers(init!.headers);
    expect(init!.redirect).toBe('manual');
    expect(headers.get('Authorization')).toBe('Basic ' + btoa('fixture:secret-value'));
    requests.push(method);
    if (name === file) calls.push(method);
    if (remote.fail) return new Response(null, { status: remote.fail });
    const before = files.get(name);
    if (method === 'MKCOL') {
      if (remote.mkcolStatus !== 201 && remote.mkcolStatus !== 200 && remote.mkcolStatus !== 204 && remote.mkcolStatus !== 405) {
        return new Response(null, { status: remote.mkcolStatus });
      }
      remote.exists = true;
      return new Response(null, { status: remote.mkcolStatus });
    }
    if (method === 'PROPFIND') {
      expect(headers.get('Depth')).toBe('0');
      expect(init?.body).toContain('resourcetype');
      if (!remote.exists) return new Response(null, { status: 404 });
      const xml = '<D:multistatus xmlns:D="DAV:"><D:response><D:href>' + new URL(url).pathname +
        '</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>';
      return new Response(remote.xml(xml), { status: 207 });
    }
    if (method === 'GET') {
      const redir = remote.getRedirect?.(name);
      if (redir) return new Response(null, { status: redir.status ?? 302, headers: { Location: redir.location } });
      if (before === undefined) return new Response(null, { status: 404 });
      if (name === file && remote.afterFirstGet) {
        const fn = remote.afterFirstGet;
        remote.afterFirstGet = undefined;
        fn();
      }
      if (name !== file && remote.replaceProbe) return new Response('not our file');
      return new Response(before);
    }
    if (method === 'DELETE') {
      expect(name).toMatch(/^sing-sub-test-/);
      if (remote.cleanupFailed) return new Response(null, { status: 403 });
      files.delete(name);
      return new Response(null, { status: 204 });
    }
    if (method === 'PUT') {
      if (remote.putStatus) return new Response(null, { status: remote.putStatus, headers: { Location: 'https://storage.example/target' } });
      if (name === file && remote.locked) return new Response(null, { status: 423 });
      change(String(init!.body), name);
      if (name === file && remote.alterAfterPut) {
        const fn = remote.alterAfterPut;
        remote.alterAfterPut = undefined;
        fn();
      }
      if (name === file) {
        await remote.after();
        if (remote.lost) throw new Error('secret-value');
      }
      return new Response(null, { status: before === undefined ? 201 : 204 });
    }
    return new Response(null, { status: 405 });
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
  return { api, edit, requests, revision, act, cron, change, files, calls, remote, bucket, env, signedHeaders, dns: () => dns };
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
  for (const dir of ['http://dav.example', 'https://user@dav.example', 'https://127.0.0.1', 'https://dav.example/?token=x']) {
    expect(await api({ ...connect, directory: dir })).toEqual({ failure: 'invalid' });
  }
  expect(dns()).toBe(0);
});

it('rejects redirected PUT and missing parent MKCOL 409', async () => {
  const first = await setup();
  first.remote.putStatus = 302;
  expect(await first.api(connect)).toEqual({ failure: 'unsupported' });
  expect((await first.api()).state).toBe('off');
  expect(first.calls).toEqual([]);

  const second = await setup();
  second.remote.exists = false;
  second.remote.mkcolStatus = 409;
  expect(await second.api(connect)).toEqual({ failure: 'invalid' });
  expect((await second.api()).state).toBe('off');
});

it('supports OpenList-style servers without ETags, with GET 302 stripping auth and proxied/encoded href', async () => {
  const baseDir = 'https://dav.example/gd/dav/user%40example.com/Backup/';
  const { api, remote, files, signedHeaders, calls } = await setup(baseDir);
  remote.xml = xml => xml
    .replace('<D:href>/gd/dav/user%40example.com/Backup/sing-sub/</D:href>',
      '<D:href>http://internal:5244/dav/user@example.com/Backup/sing-sub/</D:href>');
  remote.getRedirect = name => files.has(name) ? { status: 302, location: 'https://storage.example/' + name } : undefined;
  await api({ ...connect, directory: baseDir });
  expect((await api()).state).toBe('current');
  expect(calls).toEqual(['GET', 'GET', 'PUT', 'GET']);
  expect(signedHeaders.length).toBeGreaterThan(0);
  expect(signedHeaders.every(value => value === null)).toBe(true);
});

it('rejects unsafe GET redirects to HTTP, private IP or redirect loops', async () => {
  for (const location of ['http://storage.example/a', 'https://127.0.0.1/a', 'https://loop.example/start']) {
    const { api, remote } = await setup();
    remote.getRedirect = name => name.startsWith('sing-sub-test-') ? { location } : undefined;
    expect(await api(connect)).toEqual({ failure: 'cleanup' });
    expect((await api()).state).toBe('off');
  }
});

it('creates once, checks only GET when unchanged and pushes the actual exported revision', async () => {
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
  expect(files.get(file)).not.toContain('secret-value');
  expect(calls).toEqual(['GET', 'GET', 'PUT', 'GET']);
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
  expect(calls).toEqual(['GET', 'GET', 'PUT', 'GET', 'GET', 'GET', 'GET', 'PUT', 'GET']);
  expect(files.get(file)).toContain(next.revision);
});

it('requires review on both sides, rejects stale confirmation, pulls and undoes', async () => {
  const { api, act, change, edit, cron, calls, files } = await setup();
  change(empty);
  await api(connect);
  const first = await api();
  expect(first.state).toBe('changed');
  await cron();
  expect(calls).toEqual(['GET']);
  expect((await act('preview')).preview.changes).toEqual([]);
  await act('pull');
  expect((await api()).revision).toBe(first.revision);
  change(formatBackup({ sourceRevision: 'other-1', entries: [] }));
  await edit();
  await act('sync');
  const review = await api();
  expect((await act('preview')).preview.changes[0].action).toBe('delete');
  const confirm = { version: review.version, action: 'pull', confirm: true, expectedRevision: review.revision };
  await api({ ...confirm, expectedRevision: first.revision }, 409);
  change(formatBackup({ sourceRevision: 'other-2', entries: [] }));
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
  expect(files.get(file)).toContain('"name": "test"');
});

it('never pulls partial, oversized or invalid files and allows overwrite recovery', async () => {
  const { api, act, change, calls, files } = await setup();
  await api(connect);
  for (const body of [formatBackup({ entries: [], modules: ['nodes'], sourceRevision: 'x' }), 'x'.repeat(backupLimit + 1), 'bad']) {
    change(body);
    await act('sync');
    expect(await act('preview')).toEqual({ failure: 'invalid' });
  }
  expect(calls.filter(x => x === 'PUT')).toHaveLength(1);
  await act('overwrite');
  expect(files.get(file)).toContain('"version": 3');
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

it('pauses on post-write readback mismatch without adopting the foreign file', async () => {
  const { api, act, remote, edit, change, files, cron, calls } = await setup();
  await api(connect);
  const initial = await api();
  await edit();
  remote.alterAfterPut = () => { change(empty); };
  expect(await act('sync')).toEqual({ failure: 'uncertain' });
  expect(await api()).toMatchObject({ state: 'changed', syncedAt: initial.syncedAt });
  calls.length = 0;
  await cron();
  expect(calls).toEqual([]);
  expect(files.get(file)).toBe(empty);
});

it('pauses on pre-write conflict without overwriting remote changes', async () => {
  const { api, act, remote, edit, change, files } = await setup();
  await api(connect);
  await edit();
  remote.afterFirstGet = () => { change(empty); };
  await act('sync');
  expect((await api()).state).toBe('changed');
  expect(files.get(file)).toBe(empty);
});

it('migrates legacy quoted ETag baselines to sha256 when business content matches', async () => {
  const { api, cron, bucket, calls } = await setup();
  await api(connect);
  const saved = JSON.parse(await (await bucket.get(key))!.text());
  saved.connection.baseline.tag = '"old-etag"';
  await bucket.put(key, JSON.stringify(saved));
  calls.length = 0;
  await cron();
  expect(calls).toEqual(['GET']);
  const updated = JSON.parse(await (await bucket.get(key))!.text());
  expect(updated.connection.baseline.tag).toMatch(/^sha256:[a-f0-9]{64}$/);
  expect((await api()).state).toBe('current');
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
  expect(calls).toEqual(['GET', 'GET', 'PUT', 'GET', 'GET', 'GET', 'PUT', 'GET']);
  expect(files.get(file)).toContain(revision);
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

it('redacts remote node secrets and confirms the observed fingerprint before overwrite', async () => {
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
  expect(files.get(file)).toBe(empty);
  await act('overwrite');
  expect(files.get(file)).toContain(state.revision);
});

it.each([directory.slice(0, -1), directory, folder.slice(0, -1), folder])(
  'creates only the dedicated folder and cleans only its probe for %s', async dir => {
    const { api, remote, files, requests } = await setup();
    remote.exists = false;
    await api({ ...connect, directory: dir });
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

it('aligns a new fingerprint after formatting-only changes without a PUT or workspace write', async () => {
  const { api, act, edit, calls, files, change, bucket, cron } = await setup();
  const { revision } = await edit();
  await api(connect);
  const before = await api();
  const write = vi.spyOn(bucket, 'put');
  change(files.get(file)!.replace(revision, 'another').replaceAll('\n', '\r\n'));
  calls.length = 0;
  await act('sync');
  expect(calls).toEqual(['GET']);
  expect(write.mock.calls.map(([path]) => path)).toEqual([key]);
  const next = await api();
  expect(next).toMatchObject({ state: 'current', revision });
  expect(next.version).not.toBe(before.version);
  calls.length = 0;
  await cron();
  expect(calls).toEqual(['GET']);
  expect((await api()).version).toBe(next.version);
});

it('aligns simultaneous changes if the remote already has the current local data', async () => {
  const { api, cron, edit, change, calls } = await setup();
  await api(connect);
  const { revision } = await edit();
  change(formatBackup({ sourceRevision: 'elsewhere', entries: [
    { section: 'Templates', name: 'test', content: {}, note: '' },
  ] }));
  calls.length = 0;
  await cron();
  expect(calls).toEqual(['GET']);
  expect(await api()).toMatchObject({ state: 'current', revision });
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
  expect(calls).toEqual(['GET', 'GET', 'PUT', 'GET', 'GET', 'PUT', 'GET']);
});

it('runs full probe and backup round-trip over TLS sockets on non-standard HTTPS ports', async () => {
  const encoder = new TextEncoder();
  const files = new Map<string, string>();
  const methods: string[] = [];
  let exists = false;
  vi.stubGlobal('fetch', async (input: string) => {
    expect(String(input).startsWith('https://cloudflare-dns.com/')).toBe(true);
    return Response.json({ Status: 0, Answer: [{ type: 1, data: '1.1.1.1' }] });
  });
  const connector: Connector = (address, options) => {
    expect(address).toEqual({ hostname: 'nas.example', port: 5244 });
    expect(options.secureTransport).toBe('on');
    let raw = '';
    const reply = () => {
      const sep = raw.indexOf('\r\n\r\n');
      const [requestLine] = raw.slice(0, sep).split('\r\n');
      const [method, path] = requestLine.split(' ');
      const body = raw.slice(sep + 4);
      const name = path.slice('/dav/Backup/sing-sub/'.length);
      methods.push(method);
      if (method === 'PROPFIND') {
        if (!exists) return 'HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n';
        const xml = `<D:multistatus xmlns:D="DAV:"><D:response><D:href>${path}</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>`;
        return `HTTP/1.1 207 Multi-Status\r\nContent-Length: ${encoder.encode(xml).byteLength}\r\n\r\n${xml}`;
      }
      if (method === 'MKCOL') {
        exists = true;
        return 'HTTP/1.1 201 Created\r\nContent-Length: 0\r\n\r\n';
      }
      if (method === 'PUT') {
        files.set(name, body);
        return 'HTTP/1.1 201 Created\r\nContent-Length: 0\r\n\r\n';
      }
      if (method === 'GET') {
        const stored = files.get(name);
        if (stored === undefined) return 'HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n';
        return `HTTP/1.1 200 OK\r\nContent-Length: ${encoder.encode(stored).byteLength}\r\n\r\n${stored}`;
      }
      if (method === 'DELETE') {
        files.delete(name);
        return 'HTTP/1.1 204 No Content\r\n\r\n';
      }
      return 'HTTP/1.1 405 Method Not Allowed\r\nContent-Length: 0\r\n\r\n';
    };
    let resolveResponse!: (value: string) => void;
    const responseReady = new Promise<string>(resolve => { resolveResponse = resolve; });
    return {
      opened: Promise.resolve({} as never),
      closed: Promise.resolve(),
      close: async () => {},
      writable: new WritableStream({
        write(chunk) {
          raw += new TextDecoder().decode(chunk);
          const sep = raw.indexOf('\r\n\r\n');
          if (sep === -1) return;
          const lengthMatch = /content-length:\s*(\d+)/i.exec(raw.slice(0, sep));
          const expected = lengthMatch ? Number(lengthMatch[1]) : 0;
          if (raw.length - (sep + 4) >= expected) resolveResponse(reply());
        },
      }),
      readable: new ReadableStream({
        async start(controller) {
          controller.enqueue(encoder.encode(await responseReady));
          controller.close();
        },
      }),
    };
  };

  const client = davClient('https://nas.example:5244/dav/Backup', 'Basic ' + btoa('fixture:secret'), connector);
  await client.probe();
  expect(methods).toEqual(['PROPFIND', 'MKCOL', 'PROPFIND', 'PUT', 'GET', 'PUT', 'GET', 'GET', 'DELETE', 'GET']);
  const tag = await client.put(null, empty);
  expect(tag).toMatch(/^sha256:[a-f0-9]{64}$/);
  expect(await client.version()).toBe(tag);
  expect((await client.read(tag, false)).text).toBe(empty);
});
