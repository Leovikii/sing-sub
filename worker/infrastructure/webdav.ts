import { DOMParser, onErrorStopParsing, type Element } from '@xmldom/xmldom';
import { backupLimit } from '../../shared/backup';
import { davFolder, type DavResult } from '../../shared/webdav';
import { RemoteError } from '../application/ports/remote-subscription';
import { logEvent } from '../lib/logging';
import { checkDNS, publicTarget, readBody, subscriptionRequester } from './subscription/fetch';
import type { Connector } from './subscription/socket-http';

export class DavError extends Error {
  constructor(readonly reason: NonNullable<DavResult['failure']> | 'changed') { super(reason); }
}

export function davDirectory(input: string) {
  try {
    return publicTarget(davFolder(input)).href;
  } catch { throw new DavError('invalid'); }
}

const warn = (step: string, status?: number) =>
  logEvent('warn', { operation: 'webdav', step, ...(status === undefined ? {} : { status }) });

const children = (element: Element, name: string) =>
  Array.from(element.children).filter(child => child.namespaceURI === 'DAV:' && child.localName === name);

function single(elements: Element[]) {
  if (elements.length !== 1) throw new DavError('unsupported');
  return elements[0];
}

function decodeSegments(pathname: string) {
  return pathname.replace(/\/+$/, '').split('/').filter(Boolean).map(decodeURIComponent);
}

// Depth 0 must describe the requested collection (tolerating proxy scheme/prefix and %XX normalization).
function collection(xml: string, target: string) {
  if (/<!DOCTYPE/i.test(xml)) throw new DavError('unsupported');
  const root = new DOMParser({ onError: onErrorStopParsing })
    .parseFromString(xml, 'application/xml').documentElement;
  if (root?.namespaceURI !== 'DAV:' || root.localName !== 'multistatus') throw new DavError('unsupported');
  const response = single(children(root, 'response'));
  const href = single(children(response, 'href')).textContent?.trim();
  if (!href) throw new DavError('unsupported');
  const actual = new URL(href, target);
  const expected = new URL(target);
  if ((actual.protocol !== 'https:' && actual.protocol !== 'http:') ||
      actual.username || actual.password || actual.search || actual.hash) throw new DavError('unsupported');
  const actualSegs = decodeSegments(actual.pathname);
  const expectedSegs = decodeSegments(expected.pathname);
  if (!actualSegs.length || !expectedSegs.length) throw new DavError('unsupported');
  const shared = Math.min(actualSegs.length, expectedSegs.length);
  if (shared < Math.min(expectedSegs.length, 2)) throw new DavError('unsupported');
  for (let i = 1; i <= shared; i++) {
    if (actualSegs[actualSegs.length - i] !== expectedSegs[expectedSegs.length - i]) throw new DavError('unsupported');
  }
  const values = children(response, 'propstat').flatMap(stat => {
    const status = single(children(stat, 'status')).textContent?.trim() ?? '';
    if (!/^HTTP\/\d(?:\.\d)?\s+200(?:\s|$)/.test(status)) return [];
    return children(single(children(stat, 'prop')), 'resourcetype');
  });
  single(children(single(values), 'collection'));
  return 'collection';
}

async function digest(text: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  const hex = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  return 'sha256:' + hex;
}

type Method = 'PROPFIND' | 'MKCOL' | 'GET' | 'PUT' | 'DELETE';

export function davClient(directory: string, authorization: string, connector?: Connector) {
  const base = davDirectory(directory);
  const file = 'sing-sub.json';
  const dns = new Map<string, Promise<void>>();
  const transport = subscriptionRequester((input, init) => fetch(input, init), connector, backupLimit);
  let cached: { tag: string; text?: string } | null | undefined;

  async function verifyHost(host: string, signal: AbortSignal) {
    let checked = dns.get(host);
    if (!checked) {
      checked = checkDNS(host, (input, init) => fetch(input, init), signal).catch(error => {
        dns.delete(host);
        throw error;
      });
      dns.set(host, checked);
    }
    await checked;
  }

  async function request(method: Method, name: string, body?: string): Promise<string | null> {
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(() => controller.abort(), 10_000);
    let response: Response | undefined;
    let sent = false;
    try {
      let current = new URL(base + name);
      for (let hop = 0; ; hop++) {
        await verifyHost(current.hostname, signal);
        if (signal.aborted) throw new DavError('retry');
        const headers = new Headers({ 'Accept-Encoding': 'identity' });
        if (hop === 0) headers.set('Authorization', authorization);
        let payload = body;
        if (method === 'PROPFIND') {
          headers.set('Depth', '0');
          headers.set('Content-Type', 'application/xml; charset=utf-8');
          payload = '<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>';
        } else if (method === 'PUT' && payload !== undefined) {
          headers.set('Content-Type', 'application/json; charset=utf-8');
        }
        sent = true;
        response = await transport(current.href, {
          method, headers, body: payload, signal, redirect: 'manual', cache: 'no-store',
        });
        const { status } = response;
        if (method === 'GET' && [301, 302, 303, 307, 308].includes(status)) {
          const location = response.headers.get('location');
          void response.body?.cancel().catch(() => {});
          response = undefined;
          if (!location || hop >= 3) {
            warn('redirect-limit', status);
            throw new DavError('unsupported');
          }
          try {
            current = publicTarget(location, current);
          } catch {
            warn('redirect-invalid', status);
            throw new DavError('unsupported');
          }
          continue;
        }
        if (status === 401 || status === 403) throw new DavError(hop === 0 ? 'auth' : 'retry');
        if (status === 404 && (method === 'PROPFIND' || method === 'GET')) return null;
        if (status === 409 && method === 'MKCOL') {
          warn('mkcol-parent-missing', status);
          throw new DavError('invalid');
        }
        if (status === 423 || status === 429) throw new DavError('retry');
        if (status >= 500 || status === 408) throw new DavError(method === 'PUT' ? 'uncertain' : 'retry');
        if (method === 'MKCOL' && [200, 201, 204, 405].includes(status)) return '';
        if (method === 'DELETE' && [200, 204, 404].includes(status)) return '';
        if (method === 'PUT' && [200, 201, 204].includes(status)) return '';
        if (method === 'PROPFIND' && status === 207) {
          const xml = await readBody(response, signal, 64 * 1024, true);
          if (signal.aborted) throw new DavError('retry');
          return collection(xml, base);
        }
        if (method === 'GET' && status === 200) {
          const text = await readBody(response, signal, backupLimit, true);
          if (signal.aborted) throw new DavError('retry');
          return text;
        }
        warn(method.toLowerCase() + '-status', status);
        throw new DavError('unsupported');
      }
    } catch (error) {
      if (error instanceof DavError) throw error;
      if (method === 'GET' && !signal.aborted && ((error instanceof RemoteError && error.code === 'REMOTE_SIZE') || response)) {
        throw new DavError('invalid');
      }
      if (method === 'PROPFIND' && !signal.aborted && (response || (error instanceof RemoteError && error.code === 'REMOTE_SIZE'))) {
        warn('propfind-invalid');
        throw new DavError('unsupported');
      }
      throw new DavError(method === 'PUT' && sent && !response ? 'uncertain' : 'retry');
    } finally {
      clearTimeout(timer);
      void response?.body?.cancel().catch(() => {});
      controller.abort();
    }
  }

  async function inspect(name: string): Promise<{ tag: string; text?: string } | null> {
    try {
      const text = await request('GET', name);
      if (text === null) return null;
      return { tag: await digest(text), text };
    } catch (error) {
      if (error instanceof DavError && error.reason === 'invalid') return { tag: 'invalid:unreadable' };
      throw error;
    }
  }

  async function probe() {
    if (!await request('PROPFIND', '')) {
      await request('MKCOL', '');
      if (!await request('PROPFIND', '')) {
        warn('probe-dir');
        throw new DavError('unsupported');
      }
    }
    const name = 'sing-sub-test-' + crypto.randomUUID() + '.json';
    const token = crypto.randomUUID();
    const first = JSON.stringify({ probe: token, step: 1 });
    const next = JSON.stringify({ probe: token, step: 'two' });
    let failure: DavError | undefined;
    let created = false;
    try {
      await request('PUT', name, first);
      created = true;
      if (await request('GET', name) !== first) {
        warn('probe-read-first');
        throw new DavError('unsupported');
      }
      await request('PUT', name, next);
      if (await request('GET', name) !== next) {
        warn('probe-read-next');
        throw new DavError('unsupported');
      }
    } catch (error) {
      failure = error instanceof DavError && ['auth', 'retry', 'invalid'].includes(error.reason)
        ? error : new DavError('unsupported');
      if (!created && !(error instanceof DavError && error.reason === 'uncertain')) throw failure;
    }

    // The random JSON payload proves ownership before deleting a probe file.
    try {
      const existing = await request('GET', name);
      if (existing !== null) {
        if (existing !== first && existing !== next) throw new DavError('cleanup');
        await request('DELETE', name);
        if (await request('GET', name) !== null) throw new DavError('cleanup');
      } else {
        failure ??= new DavError('unsupported');
      }
    } catch { throw new DavError('cleanup'); }
    if (failure) throw failure;
  }

  return {
    probe,
    async version() {
      cached = await inspect(file);
      return cached?.tag ?? null;
    },
    async read(expected: string, allowRefresh: boolean) {
      if (cached === undefined || cached === null || cached.tag !== expected) cached = await inspect(file);
      if (!cached) throw new DavError('changed');
      if (cached.text === undefined) throw new DavError('invalid');
      if (cached.tag !== expected && !allowRefresh) throw new DavError('changed');
      return { tag: cached.tag, text: cached.text };
    },
    async put(expected: string | null, body: string) {
      if (new TextEncoder().encode(body).length > backupLimit) throw new DavError('invalid');
      const current = await inspect(file);
      if ((current?.tag ?? null) !== expected) {
        cached = current;
        throw new DavError('changed');
      }
      cached = undefined;
      await request('PUT', file, body);
      const wanted = await digest(body);
      try {
        const after = await request('GET', file);
        if (after === null || await digest(after) !== wanted) {
          warn('put-readback-mismatch');
          throw new DavError('uncertain');
        }
      } catch (error) {
        if (error instanceof DavError && error.reason === 'uncertain') throw error;
        warn('put-readback-failed');
        throw new DavError('uncertain');
      }
      cached = { tag: wanted, text: body };
      return wanted;
    },
  };
}
