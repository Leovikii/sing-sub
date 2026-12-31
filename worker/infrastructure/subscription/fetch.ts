import { DownloadBudgetExceeded, RemoteError, type RemoteSource } from '../../application/ports/remote-subscription';
import { socketRequest, type Connector } from './socket-http';
import { parseUserInfo } from '../../domain/subscription/converter';

type Requester = (url: string, init: RequestInit) => Promise<Response>;
const limit = 2 * 1024 * 1024;

function publicAddress(address: string) {
  if (address.startsWith('[')) {
    // URL normalizes v6 to compressed lowercase hex. Only global unicast,
    // excluding protocol assignments, documentation and transition prefixes.
    const [first, second] = address.slice(1, -1).split(':');
    const prefix = parseInt(first, 16);
    const subnet = parseInt(second || '0', 16);
    return prefix >= 0x2000 && prefix < 0x4000 && prefix !== 0x2002 &&
      !(prefix === 0x2001 && (subnet < 0x200 || subnet === 0xdb8)) &&
      !(prefix >= 0x3fff && subnet < 0x1000);
  }
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(address)) return false;
  const parts = address.split('.').map(Number);
  if (parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a,b,c] = parts;
  return a > 0 && a < 224 && a !== 10 && a !== 127 &&
    !(a === 100 && b >= 64 && b <= 127) && !(a === 169 && b === 254) &&
    !(a === 172 && b >= 16 && b <= 31) &&
    !(a === 192 && (b === 168 || (b === 0 && [0, 2].includes(c)) || (b === 88 && c === 99))) &&
    !(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) &&
    !(a === 203 && b === 0 && c === 113) && address !== '168.63.129.16';
}

const literal = (host: string) => host.startsWith('[') || /^[\d.]+$/.test(host);

export function publicTarget(input: string, base?: URL) {
  try {
    const url = new URL(input, base);
    const host = url.hostname.replace(/\.$/, '');
    if (url.protocol !== 'https:' || url.port === '0' || url.username || url.password || url.hash ||
      (literal(host) ? !publicAddress(host) : !host.includes('.') ||
        /(^|\.)(localhost|internal|local|home|lan|onion|invalid|arpa)$/.test(host) || !/^[a-z0-9.-]+$/.test(host))) throw new Error();
    return url;
  } catch { throw new RemoteError('REMOTE_URL'); }
}

export async function checkDNS(host: string, request: Requester, signal: AbortSignal) {
  if (literal(host)) return;
  const [ipv4, ipv6] = await Promise.all(['A', 'AAAA'].map(async type => {
    const response = await request('https://cloudflare-dns.com/dns-query?name=' + encodeURIComponent(host) + '&type=' + type,
      { signal, redirect: 'manual', headers: { Accept: 'application/dns-json' } });
    if (!response.ok) throw new RemoteError('REMOTE_FETCH');
    const body = await response.json() as { Status: number; Answer?: { type: number; data: string }[] };
    if (!Number.isInteger(body.Status)) throw new RemoteError('REMOTE_URL');
    return { status: body.Status, addresses: (body.Answer ?? []).filter(answer => answer.type === 1 || answer.type === 28) };
  }));
  if (ipv4.status !== 0 || (ipv6.status !== 0 && !ipv4.addresses.some(answer => answer.type === 1))) {
    throw new RemoteError('REMOTE_URL');
  }
  // Inspect even partial answers on failed lookups before accepting the public A fallback.
  const addresses = [...ipv4.addresses, ...ipv6.addresses];
  if (!addresses.length || addresses.some(({ data, type }) => {
    if (type === 1) return !publicAddress(data);
    return !/^[a-f0-9:]+$/i.test(data) || !publicAddress(new URL('https://[' + data + ']').hostname);
  })) throw new RemoteError('REMOTE_URL');
}

export async function readBody(response: Response, signal: AbortSignal, maxBytes = limit, fatal = false) {
  if (Number(response.headers.get('content-length')) > maxBytes) throw new RemoteError('REMOTE_SIZE');
  const reader = response.body?.getReader();
  if (!reader) throw new RemoteError('REMOTE_EMPTY');
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  const decoder = new TextDecoder('utf-8', { fatal });
  let size = 0;
  let result = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return result + decoder.decode();
      size += value.byteLength;
      if (size > maxBytes) throw new RemoteError('REMOTE_SIZE');
      result += decoder.decode(value, { stream: true });
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
  }
}

const httpsPorts = new Set(['', '443', '2053', '2083', '2087', '2096', '8443']);

// Both transports run inside the same validated redirect loop and Cron budget.
export function subscriptionRequester(native: Requester, connector?: Connector, maxBytes = limit): Requester {
  return async (input, init) => {
    const url = new URL(input);
    if (!literal(url.hostname) && httpsPorts.has(url.port)) return native(input, init);
    const connect = connector ?? (await import('cloudflare:sockets')).connect;
    return socketRequest(url, init, maxBytes, connect);
  };
}

// One budget per scheduled or manual batch. Count DNS queries, redirects and body requests together.
export function scheduledDownloader(request: Requester = subscriptionRequester(fetch)) {
  const dns = new Map<string, Promise<void>>();
  let remaining = 40;
  const limited: Requester = async (url, init) => {
    if (!remaining) throw new DownloadBudgetExceeded();
    remaining--;
    return request(url, init);
  };
  return (source: RemoteSource) => fetchSubscription(source, limited, dns);
}

export async function fetchSubscription(source: RemoteSource, request: Requester = subscriptionRequester(fetch), dns?: Map<string, Promise<void>>) {
  const controller = new AbortController();
  const { signal } = controller;
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    let url = publicTarget(source.url);
    for (let hop = 0; ; hop++) {
      const host = url.hostname;
      let checked = dns?.get(host);
      if (!checked) {
        checked = checkDNS(host, request, dns ? AbortSignal.timeout(5000) : signal).catch(error => {
          dns?.delete(host);
          throw error;
        });
        dns?.set(host, checked);
      }
      await checked;
      if (signal.aborted) throw new RemoteError('REMOTE_TIMEOUT');
      const response = await request(url.href, {
        redirect: 'manual', signal, cache: 'no-store',
        headers: { 'User-Agent': source.userAgent || 'sing-box/1.14.0' },
      });
      if ([301,302,303,307,308].includes(response.status)) {
        void response.body?.cancel().catch(() => {});
        const location = response.headers.get('location');
        if (!location || hop >= 3) throw new RemoteError('REMOTE_REDIRECT');
        const next = publicTarget(location, url);
        if (next.origin !== url.origin && source.userAgent) source = { url: next.href };
        url = next;
        continue;
      }
      if ([525,526].includes(response.status)) throw new RemoteError('REMOTE_TLS');
      if (!response.ok) throw new RemoteError('REMOTE_FETCH');
      const rawText = await readBody(response, signal);
      if (signal.aborted) throw new RemoteError('REMOTE_TIMEOUT');
      return { rawText, subscriptionInfo: parseUserInfo(response.headers.get('Subscription-Userinfo')) };
    }
  } catch (error) {
    if (signal.aborted) throw new RemoteError('REMOTE_TIMEOUT');
    if (error instanceof DownloadBudgetExceeded || error instanceof RemoteError) throw error;
    throw new RemoteError(error instanceof Error && /certificate|tls|ssl/i.test(error.message) ? 'REMOTE_TLS' : 'REMOTE_FETCH');
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
