import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, apiRequest, onApiUnauthorized } from '../../src/api/client';

afterEach(() => vi.unstubAllGlobals());

describe('typed API client', () => {
  it('unwraps successful data envelopes', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ data: { ok: true } }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )));

    await expect(apiRequest<{ ok: boolean }>('/api/test')).resolves.toEqual({ ok: true });
  });

  it('maps structured failures without string matching', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      error: {
        code: 'REVISION_CONFLICT',
        details: { message: 'Reload before saving' },
        requestId: 'request-1',
      },
    }), { status: 409 })));

    const error = await apiRequest('/api/test').catch(value => value);
    expect(error).toBeInstanceOf(ApiClientError);
    expect(error).toMatchObject({
      message: 'Reload before saving',
      status: 409,
      code: 'REVISION_CONFLICT',
      requestId: 'request-1',
    });
  });

  it('rejects malformed success payloads', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 200 })));
    await expect(apiRequest('/api/test')).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });

  it('notifies subscribers before rejecting an unauthorized response', async () => {
    const handler = vi.fn();
    const unsubscribe = onApiUnauthorized(handler);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      error: { code: 'NOT_AUTHENTICATED' },
    }), { status: 401 })));

    await expect(apiRequest('/api/test')).rejects.toMatchObject({ status: 401 });
    expect(handler).toHaveBeenCalledOnce();
    unsubscribe();
  });

  it('leaves the Cloudflare login redirect to top-level navigation', async () => {
    const handler = vi.fn();
    const unsubscribe = onApiUnauthorized(handler);
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, {
      status: 302, headers: { Location: 'https://team.cloudflareaccess.com/cdn-cgi/access/login/test' },
    }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      await expect(apiRequest('/api/bootstrap')).rejects.toMatchObject({ status: 401, code: 'NOT_AUTHENTICATED' });
      expect(fetchMock).toHaveBeenCalledWith('/api/bootstrap', expect.objectContaining({ redirect: 'manual' }));
      expect(handler).toHaveBeenCalledOnce();
    } finally {
      unsubscribe();
    }
  });

  it.each([401, 403])('recognizes an HTML %s Access response', async (status) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html></html>', {
      status, headers: { 'Content-Type': 'Text/HTML' },
    })));
    await expect(apiRequest('/api/bootstrap')).rejects.toMatchObject({ status: 401, code: 'NOT_AUTHENTICATED' });
  });

  it('recognizes an opaque redirect but leaves a keys outage in the ordinary error path', async () => {
    const handler = vi.fn();
    const unsubscribe = onApiUnauthorized(handler);
    const opaque = new Response();
    Object.defineProperty(opaque, 'type', { value: 'opaqueredirect' });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(opaque).mockResolvedValueOnce(
      Response.json({ error: { code: 'SERVICE_UNAVAILABLE' } }, { status: 503 }),
    ));
    try {
      await expect(apiRequest('/api/bootstrap')).rejects.toMatchObject({ status: 401, code: 'NOT_AUTHENTICATED' });
      await expect(apiRequest('/api/bootstrap')).rejects.toMatchObject({ status: 503, code: 'SERVICE_UNAVAILABLE' });
      expect(handler).toHaveBeenCalledTimes(1);
    } finally {
      unsubscribe();
    }
  });
});
