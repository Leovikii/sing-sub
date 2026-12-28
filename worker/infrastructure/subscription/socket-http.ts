import { RemoteError } from '../../application/ports/remote-subscription';

type Connection = Pick<Socket, 'readable' | 'writable' | 'opened' | 'closed' | 'close'>;
export type Connector = (address: SocketAddress, options: SocketOptions) => Connection;

const invalid = () => new RemoteError('REMOTE_FETCH');
const tooLarge = () => new RemoteError('REMOTE_SIZE');

// Bound framing separately from payload, including chunk extensions.
async function responseFrom(reader: ReadableStreamDefaultReader<Uint8Array>, limit: number) {
  let bytes: Uint8Array = new Uint8Array();
  let offset = 0;
  let framing = 32768;
  async function available() {
    while (offset === bytes.length) {
      const part = await reader.read();
      if (part.done) return false;
      bytes = part.value;
      offset = 0;
    }
    return true;
  }
  async function line() {
    let value = '';
    for (;;) {
      if (offset === bytes.length && !await available()) throw invalid();
      if (--framing < 0) throw invalid();
      const byte = bytes[offset++];
      if (byte === 10) {
        if (!value.endsWith('\r')) throw invalid();
        return value.slice(0, -1);
      }
      value += String.fromCharCode(byte);
    }
  }
  const statusLine = /^HTTP\/1\.[01] ([2-5]\d\d)(?: |$)/.exec(await line());
  if (!statusLine) throw invalid();
  const status = Number(statusLine[1]);
  const headers = new Headers();
  for (;;) {
    const field = await line();
    if (!field) break;
    const colon = field.indexOf(':');
    if (colon <= 0) throw invalid();
    headers.append(field.slice(0, colon), field.slice(colon + 1).trim());
  }
  if (status >= 300 || status === 204 || status === 205) return new Response(null, { status, headers });
  const length = headers.get('content-length');
  const transfer = headers.get('transfer-encoding')?.toLowerCase();
  if (headers.has('content-encoding') && headers.get('content-encoding')?.toLowerCase() !== 'identity') throw invalid();
  if (transfer !== undefined && (transfer !== 'chunked' || length !== null)) throw invalid();
  if (length !== null && !/^\d+$/.test(length)) throw invalid();
  if (Number(length) > limit) throw tooLarge();

  const chunks: Uint8Array[] = [];
  let size = 0;
  async function copy(count?: number) {
    if (count !== undefined && count > limit - size) throw tooLarge();
    while (count !== 0) {
      if (!await available()) {
        if (count !== undefined) throw invalid();
        return;
      }
      const take = Math.min(bytes.length - offset, count ?? Infinity);
      if (size + take > limit) throw tooLarge();
      chunks.push(bytes.slice(offset, offset + take));
      size += take;
      offset += take;
      if (count !== undefined) count -= take;
    }
  }
  if (transfer === 'chunked') {
    for (;;) {
      const hex = (await line()).split(';', 1)[0].trim();
      if (!/^[a-f0-9]+$/i.test(hex)) throw invalid();
      const count = parseInt(hex, 16);
      if (!count) {
        while (await line()) { /* discard trailers */ }
        break;
      }
      await copy(count);
      if (await line() !== '') throw invalid();
    }
    headers.delete('transfer-encoding');
  } else {
    await copy(length === null ? undefined : Number(length));
  }
  const body = new Uint8Array(size);
  let cursor = 0;
  for (const chunk of chunks) {
    body.set(chunk, cursor);
    cursor += chunk.byteLength;
  }
  return new Response(body, { status, headers });
}

export async function socketRequest(url: URL, init: RequestInit, limit: number, connect: Connector) {
  if (url.protocol !== 'https:') throw invalid();
  const method = (init.method ?? 'GET').toUpperCase();
  if (/[\r\n]/.test(method)) throw invalid();
  let payload: Uint8Array | undefined;
  if (init.body !== undefined && init.body !== null) {
    if (typeof init.body === 'string') payload = new TextEncoder().encode(init.body);
    else if (init.body instanceof Uint8Array) payload = init.body;
    else throw invalid();
  }
  let headers: Headers;
  try { headers = new Headers(init.headers); } catch { throw invalid(); }
  const lines = [`${method} ${url.pathname}${url.search} HTTP/1.1`, `Host: ${url.host}`];
  if (!headers.has('user-agent')) lines.push('User-Agent: sing-box/1.14.0');
  headers.forEach((value, name) => {
    const lower = name.toLowerCase();
    if (lower === 'host' || lower === 'connection' || lower === 'transfer-encoding' || lower === 'content-length') return;
    if (/[\r\n]/.test(name) || /[\r\n]/.test(value)) throw invalid();
    lines.push(`${name}: ${value}`);
  });
  if (!headers.has('accept-encoding')) lines.push('Accept-Encoding: identity');
  if (payload || method === 'PUT') lines.push(`Content-Length: ${payload?.byteLength ?? 0}`);
  lines.push('Connection: close', '', '');
  const head = new TextEncoder().encode(lines.join('\r\n'));
  const signal = init.signal;
  if (signal?.aborted) throw new RemoteError('REMOTE_TIMEOUT');
  const socket = connect({ hostname: url.hostname.replace(/^\[|\]$/g, ''), port: Number(url.port || 443) },
    { secureTransport: 'on', allowHalfOpen: false });
  void socket.closed.catch(() => {});
  const close = () => { void socket.close().catch(() => {}); };
  async function exchange() {
    await socket.opened;
    const writer = socket.writable.getWriter();
    try {
      await writer.write(head);
      if (payload?.byteLength) await writer.write(payload);
    }
    finally { writer.releaseLock(); }
    const reader = socket.readable.getReader();
    try { return await responseFrom(reader, limit); }
    finally { reader.releaseLock(); }
  }
  let abort!: () => void;
  const timeout = new Promise<never>((_, reject) => {
    abort = () => reject(new RemoteError('REMOTE_TIMEOUT'));
    signal?.addEventListener('abort', abort, { once: true });
  });
  try {
    const work = exchange();
    void work.catch(() => {});
    return await Promise.race([work, timeout]);
  } finally {
    signal?.removeEventListener('abort', abort);
    close();
  }
}

export const socketGet = (url: URL, init: RequestInit, limit: number, connect: Connector) =>
  socketRequest(url, { ...init, method: 'GET' }, limit, connect);
