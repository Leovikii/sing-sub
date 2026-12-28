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

  const body = new Uint8Array(length === null ? limit : Number(length));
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
      body.set(bytes.subarray(offset, offset + take), size);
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
  return new Response(body.subarray(0, size), { status, headers });
}

export async function socketGet(url: URL, init: RequestInit, limit: number, connect: Connector) {
  const agent = new Headers(init.headers).get('user-agent') ?? 'sing-box/1.14.0';
  const request = [
    `GET ${url.pathname}${url.search} HTTP/1.1`, `Host: ${url.host}`, `User-Agent: ${agent}`,
    'Accept-Encoding: identity', 'Connection: close', '', '',
  ].join('\r\n');
  const signal = init.signal;
  if (signal?.aborted) throw new RemoteError('REMOTE_TIMEOUT');
  const socket = connect({ hostname: url.hostname.replace(/^\[|\]$/g, ''), port: Number(url.port || 443) },
    { secureTransport: 'on', allowHalfOpen: false });
  void socket.closed.catch(() => {});
  const close = () => { void socket.close().catch(() => {}); };
  async function exchange() {
    await socket.opened;
    const writer = socket.writable.getWriter();
    try { await writer.write(new TextEncoder().encode(request)); }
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
