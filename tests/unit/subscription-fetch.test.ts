import { describe, expect, it, vi } from 'vitest';
import { fetchSubscription, publicTarget } from '../../worker/infrastructure/subscription/fetch';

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
});
