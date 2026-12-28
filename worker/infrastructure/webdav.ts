import { DOMParser, type Element } from '@xmldom/xmldom';
import { backupLimit } from '../../shared/backup';
import { davFolder, type DavResult } from '../../shared/webdav';
import { checkDNS, publicTarget, readBody } from './subscription/fetch';

export class DavError extends Error {
  constructor(readonly reason: NonNullable<DavResult['failure']> | 'changed') { super(reason); }
}

export function davDirectory(input: string) {
  try {
    return publicTarget(davFolder(input)).href;
  } catch { throw new DavError('invalid'); }
}

const strong = (tag: string | null): tag is string => !!tag && /^"[!#-~]{1,512}"$/.test(tag);
const children = (element: Element, name: string) =>
  Array.from(element.children).filter(child => child.namespaceURI === 'DAV:' && child.localName === name);

function single(elements: Element[]) {
  if (elements.length !== 1) throw new DavError('unsupported');
  return elements[0];
}

// Depth 0 must describe exactly the requested resource, never another href's tag.
function property(xml: string, target: string, name: 'resourcetype' | 'getetag') {
  if (/<!DOCTYPE/i.test(xml)) throw new DavError('unsupported');
  const root = new DOMParser({ onError: () => { throw new Error(); } })
    .parseFromString(xml, 'application/xml').documentElement;
  if (root?.namespaceURI !== 'DAV:' || root.localName !== 'multistatus') throw new DavError('unsupported');
  const response = single(children(root, 'response'));
  const href = single(children(response, 'href')).textContent?.trim();
  if (!href) throw new DavError('unsupported');
  const actual = new URL(href, target);
  const expected = new URL(target);
  const path = (url: URL) => decodeURI(url.pathname).replace(/\/$/, '');
  if (actual.origin !== expected.origin || actual.username || actual.password || actual.search || actual.hash ||
      path(actual) !== path(expected)) throw new DavError('unsupported');
  const values = children(response, 'propstat').flatMap(stat => {
    const status = single(children(stat, 'status')).textContent?.trim() ?? '';
    if (!/^HTTP\/\d(?:\.\d)?\s+200(?:\s|$)/.test(status)) return [];
    return children(single(children(stat, 'prop')), name);
  });
  const value = single(values);
  if (name === 'resourcetype') {
    single(children(value, 'collection'));
    return 'collection';
  }
  const tag = value.textContent?.trim() ?? null;
  if (value.children.length || !strong(tag)) throw new DavError('unsupported');
  return tag;
}

type Method = 'PROPFIND' | 'MKCOL' | 'GET' | 'PUT' | 'DELETE';

export function davClient(directory: string, authorization: string) {
  const base = davDirectory(directory);
  const file = 'sing-sub.json';
  let dns: Promise<void> | undefined;

  async function request(method: Method, name: string, match?: string | null, body?: string) {
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(() => controller.abort(), 10_000);
    let response: Response | undefined;
    let sent = false;
    try {
      try {
        await (dns ??= checkDNS(new URL(base).hostname, fetch, signal));
      } catch (error) {
        dns = undefined;
        throw error;
      }
      if (signal.aborted) throw new DavError('retry');
      const headers = new Headers({ Authorization: authorization, 'Accept-Encoding': 'identity' });
      if (match === null) headers.set('If-None-Match', '*');
      else if (match) headers.set('If-Match', match);
      const prop = name ? 'getetag' : 'resourcetype';
      if (method === 'PROPFIND') {
        headers.set('Depth', '0');
        headers.set('Content-Type', 'application/xml; charset=utf-8');
        body = '<d:propfind xmlns:d="DAV:"><d:prop><d:' + prop + '/></d:prop></d:propfind>';
      } else if (body) headers.set('Content-Type', 'application/json; charset=utf-8');
      sent = true;
      response = await fetch(base + name, { method, headers, body, signal, redirect: 'manual', cache: 'no-store' });
      const { status } = response;
      if (status === 401 || status === 403) throw new DavError('auth');
      if (status === 404 && method === 'PROPFIND') return null;
      if (status === 412 || status === 404 && method === 'GET') throw new DavError('changed');
      if (status === 423 || status === 429) throw new DavError('retry');
      if (status >= 500 || status === 408) throw new DavError(method === 'PUT' ? 'uncertain' : 'retry');
      if (method === 'MKCOL' && (status === 201 || status === 405)) return '';
      if (method === 'DELETE' && [200, 204, 404].includes(status)) return '';
      if (method === 'PUT' && [200, 201, 204].includes(status)) {
        const tag = response.headers.get('etag');
        if (!strong(tag) || tag === match) throw new DavError('uncertain');
        return tag;
      }
      if (method === 'PROPFIND' && status === 207) {
        const xml = await readBody(response, signal, 64 * 1024, true);
        if (signal.aborted) throw new DavError('retry');
        return property(xml, base + name, prop);
      }
      if (method === 'GET' && status === 200) {
        const text = await readBody(response, signal, backupLimit, true);
        if (signal.aborted) throw new DavError('retry');
        return text;
      }
      throw new DavError('unsupported');
    } catch (error) {
      if (error instanceof DavError) throw error;
      if (method === 'GET' && response && !signal.aborted) throw new DavError('invalid');
      if (method === 'PROPFIND' && response && !signal.aborted) throw new DavError('unsupported');
      throw new DavError(method === 'PUT' && sent && !response ? 'uncertain' : 'retry');
    } finally {
      clearTimeout(timer);
      void response?.body?.cancel().catch(() => {});
      controller.abort();
    }
  }

  // First access can refresh a provider's metadata. Only accept a body
  // bracketed by matching tags, never refresh a confirmed pull's version.
  async function read(name: string, expected: string, allowRefresh: boolean) {
    let tag = expected;
    for (let i = 0; i < (allowRefresh ? 2 : 1); i++) {
      const text = (await request('GET', name, tag))!;
      const after = await request('PROPFIND', name);
      if (after === tag) return { tag, text };
      if (!after) break;
      tag = after;
    }
    throw new DavError('changed');
  }

  async function probe() {
    if (!await request('PROPFIND', '')) {
      await request('MKCOL', '');
      if (!await request('PROPFIND', '')) throw new DavError('unsupported');
    }
    const name = 'sing-sub-test-' + crypto.randomUUID() + '.json';
    const token = crypto.randomUUID();
    const first = token + 'A';
    const next = token + 'B';
    let failure: DavError | undefined;
    let original: string | undefined;
    let created = false;
    try {
      const receipt = (await request('PUT', name, null, first))!;
      created = true;
      const initial = await read(name, receipt, true);
      if (initial.text !== first) throw new DavError('unsupported');
      original = initial.tag;
      await request('PUT', name, original, next);
      for (const condition of [null, original]) {
        try {
          await request('PUT', name, condition, first);
          throw new DavError('unsupported');
        } catch (error) {
          if (!(error instanceof DavError && error.reason === 'changed')) throw error;
        }
      }
    } catch (error) {
      failure = error instanceof DavError && ['auth', 'retry'].includes(error.reason)
        ? error : new DavError('unsupported');
      if (!created && !(error instanceof DavError && error.reason === 'uncertain')) throw failure;
    }

    // The random body proves ownership even when a PUT receipt was lost.
    try {
      const tag = await request('PROPFIND', name);
      if (tag) {
        const result = await read(name, tag, true);
        if (result.text !== first && result.text !== next) throw new DavError('cleanup');
        if (result.text !== next || result.tag === original) failure ??= new DavError('unsupported');
        await request('DELETE', name, result.tag);
      } else failure ??= new DavError('unsupported');
    } catch { throw new DavError('cleanup'); }
    if (failure) throw failure;
  }

  return {
    probe,
    version: () => request('PROPFIND', file),
    read: (expected: string, allowRefresh: boolean) => read(file, expected, allowRefresh),
    async put(tag: string | null, body: string) {
      if (new TextEncoder().encode(body).length > backupLimit) throw new DavError('invalid');
      return (await request('PUT', file, tag, body))!;
    },
  };
}
