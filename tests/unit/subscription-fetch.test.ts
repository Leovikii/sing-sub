import { DownloadBudgetExceeded } from '../../worker/application/ports/remote-subscription';
import { describe, expect, it, vi } from 'vitest';
import { fetchSubscription, publicTarget, scheduledDownloader, subscriptionRequester } from '../../worker/infrastructure/subscription/fetch';
import { socketRequest } from '../../worker/infrastructure/subscription/socket-http';

function fixture(...messages: string[]) {
  const sent: string[] = [];
  const close = vi.fn(async () => {});
  const connect = vi.fn(() => ({
    opened: Promise.resolve({}), closed: Promise.resolve(), close,
    writable: new WritableStream<Uint8Array>({ write(chunk) { sent.push(new TextDecoder().decode(chunk)); } }),
    readable: new ReadableStream<Uint8Array>({
      start(controller) {
        const wire = new TextEncoder().encode(messages.shift() ?? '');
        for (let i = 0; i < wire.length; i += 3) controller.enqueue(wire.slice(i, i + 3));
        controller.close();
      },
    }),
  }));
  const native = vi.fn(async (input: string) => new URL(input).hostname === 'cloudflare-dns.com'
    ? Response.json({ Status: 0, Answer: [{ type: 1, data: '1.1.1.1' }] })
    : new Response('native'));
  return { sent, close, connect, native, request: subscriptionRequester(native, connect) };
}

describe('HTTPS socket transport', () => {
  it('uses native fetch for standard domain ports only', async () => {
    const { request, connect } = fixture();
    for (const port of [443, 2053, 2083, 2087, 2096, 8443]) {
      expect((await fetchSubscription({ url: 'https://provider.example:' + port }, request)).rawText).toBe('native');
    }
    expect(connect).not.toHaveBeenCalled();
  });

  it('sends a TLS GET and reads a split fixed-length body and usage', async () => {
    const { request, connect, sent, close, native } = fixture(
      'HTTP/1.1 200 OK\r\nContent-Length: 5\r\nSubscription-Userinfo: total=10\r\n\r\nhello');
    const result = await fetchSubscription({ url: 'https://1.1.1.1:2000/a?x=1' }, request);
    expect(result).toEqual({ rawText: 'hello', subscriptionInfo: { total: 10 } });
    expect(connect).toHaveBeenCalledWith({ hostname: '1.1.1.1', port: 2000 }, expect.objectContaining({ secureTransport: 'on' }));
    expect(sent[0]).toContain('GET /a?x=1 HTTP/1.1\r\nHost: 1.1.1.1:2000\r\n');
    expect(sent[0]).toContain('Accept-Encoding: identity\r\nConnection: close\r\n\r\n');
    expect(native).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
  });

  it('validates redirected domains and reads chunk extensions and trailers across frames', async () => {
    const { request, connect, native, sent } = fixture(
      'HTTP/1.1 302 Found\r\nLocation: https://provider.example:2000/next\r\n\r\n',
      'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3;ext=1\r\n猫\r\n1\r\n!\r\n0\r\nX-End: yes\r\n\r\n');
    expect((await fetchSubscription({ url: 'https://[2606:4700:4700::1111]', userAgent: 'custom' }, request)).rawText).toBe('猫!');
    expect(connect).toHaveBeenCalledTimes(2);
    expect(native).toHaveBeenCalledTimes(2);
    expect(sent[1]).not.toContain('custom');
  });

  it.each([
    ['302 Found\r\nLocation: https://127.0.0.1:2000/\r\n\r\n', 'REMOTE_URL'],
    ['200 OK\r\nContent-Length: 2097153\r\n\r\n', 'REMOTE_SIZE'],
    ['200 OK\r\nTransfer-Encoding: chunked\r\n\r\n200001\r\n', 'REMOTE_SIZE'],
    ['200 OK\r\nContent-Length: 3\r\n\r\nx', 'REMOTE_FETCH'],
    ['200 OK\r\nTransfer-Encoding: chunked\r\n\r\n1\r\nx\r\n', 'REMOTE_FETCH'],
    ['200 OK\r\nTransfer-Encoding: chunked\r\nContent-Length: 1\r\n\r\n', 'REMOTE_FETCH'],
  ])('rejects unsafe or incomplete response %#', async (wire, code) => {
    const { request, close } = fixture('HTTP/1.1 ' + wire);
    await expect(fetchSubscription({ url: 'https://1.1.1.1' }, request)).rejects.toThrow(code);
    expect(close).toHaveBeenCalledOnce();
  });

  it('counts socket connections against the daily budget', async () => {
    const { request, connect } = fixture(...Array(40).fill('HTTP/1.1 200 OK\r\nContent-Length: 1\r\n\r\nx'));
    const download = scheduledDownloader(request);
    const source = { url: 'https://1.1.1.1' };
    for (let i = 0; i < 40; i++) await download(source);
    await expect(download(source)).rejects.toBeInstanceOf(DownloadBudgetExceeded);
    expect(connect).toHaveBeenCalledTimes(40);
  });

  it('closes stalled handshakes at the shared deadline and never downgrades TLS', async () => {
    vi.useFakeTimers();
    try {
      const { request, connect, close } = fixture();
      const socket = connect();
      connect.mockReturnValueOnce({ ...socket, opened: new Promise(() => {}) });
      const source = { url: 'https://1.1.1.1' };
      const assertion = expect(fetchSubscription(source, request)).rejects.toThrow('REMOTE_TIMEOUT');
      await vi.advanceTimersByTimeAsync(10000);
      await assertion;
      expect(close).toHaveBeenCalledOnce();
      connect.mockImplementationOnce(() => { throw new Error('certificate mismatch'); });
      await expect(fetchSubscription(source, request)).rejects.toThrow('REMOTE_TLS');
    } finally { vi.useRealTimers(); }
  });
});

describe('public subscription downloads', () => {
  it('rejects local, reserved, metadata, credentials and non-HTTPS URLs', () => {
    for (const host of ['localhost.', 'x.localhost', 'router.local', 'metadata.google.internal', '0', '0x7f000001', '127.1',
      '10.0.1.2', '192.168.1.1', '172.31.0.1', '100.64.0.1', '169.254.169.254', '224.0.0.1', '192.0.2.1', '[::1]', '[::ffff:127.0.0.1]',
      '[fc00::1]', '[fe80::1]', '[2001:db8::1]', '[2002:7f00:1::]', 'u:p@example.com']) {
      expect(() => publicTarget('https://' + host)).toThrow('REMOTE_URL');
    }
    expect(() => publicTarget('http://example.com')).toThrow('REMOTE_URL');
    expect(publicTarget('https://[2606:4700:4700::1111]/').protocol).toBe('https:');
  });
  it('fails closed on mixed public and private DNS answers', async () => {
    const request = vi.fn(async () => Response.json({ Status: 0, Answer: [{ type: 1, data: '1.1.1.1' }, { type: 1, data: '10.1.2.3' }] }));
    await expect(fetchSubscription({ url: 'https://example.com/secret' }, request)).rejects.toThrow('REMOTE_URL');
    expect(request).toHaveBeenCalledTimes(2);
  });
  it('checks each redirect and enforces the hop limit', async () => {
    const request = vi.fn(async () => Response.redirect('https://127.0.0.1/secret'));
    await expect(fetchSubscription({ url: 'https://1.1.1.1' }, request)).rejects.toThrow('REMOTE_URL');
    expect(request).toHaveBeenCalledTimes(1);
    request.mockImplementation(async () => Response.redirect('https://1.1.1.1/next'));
    await expect(fetchSubscription({ url: 'https://1.1.1.1' }, request)).rejects.toThrow('REMOTE_REDIRECT');
    expect(request).toHaveBeenCalledTimes(5);
  });
  it('bounds streamed data and hides network exception details', async () => {
    const source = { url: 'https://1.1.1.1/token' };
    await expect(fetchSubscription(source, async () => new Response(new Uint8Array(2097153)))).rejects.toThrow('REMOTE_SIZE');
    await expect(fetchSubscription(source, async () => { throw new Error(source.url); })).rejects.toThrow(/^REMOTE_FETCH$/);
    await expect(fetchSubscription(source, async () => new Response(null, { status: 526 }))).rejects.toThrow('REMOTE_TLS');
  });
  it('reads usage and uses the configured agent', async () => {
    for (const userAgent of [undefined, 'Custom']) {
      const result = await fetchSubscription({ url: 'https://1.1.1.1', userAgent }, async (_, init) => {
        expect(init?.redirect).toBe('manual');
        expect(new Headers(init?.headers).get('user-agent')).toBe(userAgent || 'sing-box/1.14.0');
        return new Response('data', { headers: { 'Subscription-Userinfo': 'total=123' } });
      });
      expect(result).toEqual({ rawText: 'data', subscriptionInfo: { total: 123 } });
    }
  });
  it('checks DNS again after redirect and does not forward private agents between hosts', async () => {
    const hosts: string[] = [];
    const result = await fetchSubscription({ url: 'https://a.example', userAgent: 'custom' }, async (input, init) => {
      const url = new URL(input);
      if (url.hostname === 'cloudflare-dns.com') {
        expect(init.redirect).toBe('manual');
        hosts.push(url.searchParams.get('name')!);
        return Response.json({ Status: 0, Answer: [{ type: 28, data: '2606:4700:4700::1111' }] });
      }
      const agent = new Headers(init.headers).get('user-agent');
      if (url.hostname === 'a.example') {
        expect(agent).toBe('custom');
        return Response.redirect('https://b.example');
      }
      expect(agent).toBe('sing-box/1.14.0');
      return new Response('fixture');
    });
    expect(hosts).toEqual(['a.example','a.example','b.example','b.example']);
    expect(result.rawText).toBe('fixture');
  });
  it('tolerates AAAA SERVFAIL only with a successful public A answer and no nonpublic addresses', async () => {
    const download = (ipv4?: string, ipv6?: string) => fetchSubscription({ url: 'https://provider.example' }, async input => {
      const url = new URL(input);
      if (url.hostname === 'provider.example') return new Response('fixture');
      return Response.json(url.searchParams.get('type') === 'A'
        ? { Status: 0, Answer: ipv4 ? [{ type: 1, data: ipv4 }] : [] }
        : { Status: 2, Answer: ipv6 ? [{ type: 28, data: ipv6 }] : [] });
    });
    await expect(download('1.1.1.1')).resolves.toMatchObject({ rawText: 'fixture' });
    await expect(download()).rejects.toThrow('REMOTE_URL');
    await expect(download('10.0.0.1')).rejects.toThrow('REMOTE_URL');
    await expect(download('1.1.1.1', '::1')).rejects.toThrow('REMOTE_URL');
    await expect(download(undefined, '2606:4700:4700::1111')).rejects.toThrow('REMOTE_URL');
  });
  it('uses one deadline including body reads', async () => {
    vi.useFakeTimers();
    try {
      const pending = fetchSubscription({ url: 'https://1.1.1.1' }, async () => new Response(new ReadableStream()));
      const result = expect(pending).rejects.toThrow('REMOTE_TIMEOUT');
      await vi.advanceTimersByTimeAsync(10000);
      await result;
    } finally { vi.useRealTimers(); }
  });

  it('evicts failed DNS entries from shared cache and rejects malformed IPv4 literals', async () => {
    const dns = new Map<string, Promise<void>>();
    let attempts = 0;
    const requester = async (input: string) => {
      const url = new URL(input);
      if (url.hostname === 'cloudflare-dns.com') {
        attempts += 1;
        if (attempts <= 2) return new Response('err', { status: 503 });
        return Response.json({ Status: 0, Answer: url.searchParams.get('type') === 'A' ? [{ type: 1, data: '1.1.1.1' }] : [] });
      }
      return new Response('ok');
    };
    await expect(fetchSubscription({ url: 'https://retry.example' }, requester, dns)).rejects.toThrow('REMOTE_FETCH');
    expect(dns.has('retry.example')).toBe(false);
    await expect(fetchSubscription({ url: 'https://retry.example' }, requester, dns)).resolves.toMatchObject({ rawText: 'ok' });
    await expect(fetchSubscription({ url: 'https://bad.example' }, async input => {
      const url = new URL(input);
      return Response.json({ Status: 0, Answer: url.searchParams.get('type') === 'A' ? [{ type: 1, data: '1.2..4' }] : [] });
    })).rejects.toThrow('REMOTE_URL');
  });

  it('trims chunked hex sizes before extensions and avoids unhandled rejections on socket timeout', async () => {
    const encoder = new TextEncoder();
    const socket: Parameters<typeof socketRequest>[3] = () => ({
      opened: Promise.resolve({} as never),
      closed: Promise.resolve(),
      close: async () => {},
      writable: new WritableStream({ write: async () => {} }),
      readable: new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2 ;ext=1\r\nok\r\n0\r\n\r\n'));
          controller.close();
        },
      }),
    });
    const res = await socketRequest(new URL('https://1.1.1.1/sub'), { method: 'GET', headers: {} }, 1024, socket);
    expect(await res.text()).toBe('ok');

    const controller = new AbortController();
    const hanging: Parameters<typeof socketRequest>[3] = () => ({
      opened: new Promise(() => {}),
      closed: Promise.resolve(),
      close: async () => {},
      writable: new WritableStream(),
      readable: new ReadableStream(),
    });
    const timed = socketRequest(new URL('https://1.1.1.1/hang'), { method: 'GET', signal: controller.signal }, 1024, hanging);
    controller.abort();
    await expect(timed).rejects.toThrow('REMOTE_TIMEOUT');
  });

  it('supports WebDAV methods with bodies, custom headers, chunked assembly and rejects CRLF/non-HTTPS', async () => {
    const encoder = new TextEncoder();
    const sent: string[] = [];
    const ports: number[] = [];
    const makeSocket = (raw: string[]): Parameters<typeof socketRequest>[3] => (addr, options) => {
      ports.push(addr.port);
      expect(options.secureTransport).toBe('on');
      return {
        opened: Promise.resolve({} as never),
        closed: Promise.resolve(),
        close: async () => {},
        writable: new WritableStream({ write: async chunk => { sent.push(new TextDecoder().decode(chunk)); } }),
        readable: new ReadableStream({
          start(controller) {
            for (const part of raw) controller.enqueue(encoder.encode(part));
            controller.close();
          },
        }),
      };
    };

    const prop = await socketRequest(
      new URL('https://nas.example:5244/dav/'),
      {
        method: 'PROPFIND',
        headers: { Authorization: 'Basic abc', Depth: '0', 'Content-Type': 'application/xml; charset=utf-8' },
        body: '<d:propfind/>',
      },
      1024,
      makeSocket(['HTTP/1.1 207 Multi-Status\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n', '6\r\n world\r\n0\r\n\r\n']),
    );
    expect(prop.status).toBe(207);
    expect(await prop.text()).toBe('hello world');
    expect(ports[0]).toBe(5244);
    expect(sent.join('')).toContain('PROPFIND /dav/ HTTP/1.1\r\nHost: nas.example:5244\r\n');
    expect(sent.join('')).toContain('authorization: Basic abc\r\n');
    expect(sent.join('')).toContain('depth: 0\r\n');
    expect(sent.join('')).toContain('Content-Length: 13\r\n');
    expect(sent.join('')).toContain('Connection: close\r\n\r\n<d:propfind/>');

    sent.length = 0;
    const put = await socketRequest(
      new URL('https://nas.example:5244/dav/a.json'),
      { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{}' },
      1024,
      makeSocket(['HTTP/1.1 201 Created\r\nContent-Length: 0\r\n\r\n']),
    );
    expect(put.status).toBe(201);
    expect(sent.join('')).toContain('PUT /dav/a.json HTTP/1.1\r\n');
    expect(sent.join('')).toContain('Content-Length: 2\r\n');
    expect(sent.join('')).toContain('\r\n\r\n{}');

    await expect(socketRequest(new URL('http://nas.example:5244/dav/'), {}, 1024, makeSocket([])))
      .rejects.toThrow('REMOTE_FETCH');
    await expect(socketRequest(
      new URL('https://nas.example:5244/dav/'),
      { headers: { 'X-Bad': 'ok\r\nInjected: 1' } },
      1024,
      makeSocket([]),
    )).rejects.toThrow('REMOTE_FETCH');
  });
});
