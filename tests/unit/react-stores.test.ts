import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../src/api/endpoints';
import { bootstrapApplication, claimAutomaticRenewal, clearApplicationSession } from '../../src-react/app/session';
import { useAssetsStore } from '../../src-react/stores/assets';
import { useSessionStore } from '../../src-react/stores/session';
import { useWorkspaceStore } from '../../src-react/stores/workspace';
import type { AssetSnapshot } from '../../shared';
import { modals } from '@mantine/modals';

vi.mock('@mantine/modals', () => ({ modals: { closeAll: vi.fn() } }));

afterEach(() => {
  clearApplicationSession();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('React application stores', () => {
  it('shows stale assets after a failed refresh and clears the error on retry', async () => {
    const assets = useAssetsStore.getState();
    const cached: AssetSnapshot = { nodes: [{ path: 'sing-sub/nodes/a.json', note: '' }], templates: [] };
    assets.replace(cached);
    vi.spyOn(api, 'getAssets').mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ nodes: [], templates: [] });
    await expect(assets.load(true)).rejects.toThrow('offline');
    expect(useAssetsStore.getState()).toMatchObject({ items: cached, failed: true, loading: false, loaded: true });
    await assets.load(true);
    expect(useAssetsStore.getState()).toMatchObject({ failed: false, items: { nodes: [] } });
  });

  it('hydrates session and workspace from one bootstrap response', async () => {
    vi.spyOn(api, 'bootstrap').mockResolvedValue({
      settings: {
        subToken: 'token',
        userLogin: 'admin',
        userAvatar: '',
      },
      state: { profiles: [] },
      revision: 'revision-1',
    });

    await bootstrapApplication();

    expect(useSessionStore.getState()).toMatchObject({
      initializationStatus: 'ready',
      settings: { userLogin: 'admin' },
    });
    expect(useWorkspaceStore.getState()).toMatchObject({
      revision: 'revision-1',
      state: { profiles: [] },
    });
  });

  it('clears all cross-page state on logout or unauthorized responses', () => {
    useWorkspaceStore.getState().replace({ profiles: [] }, 'revision-2');
    useAssetsStore.getState().replace({ nodes: [], templates: [] });

    clearApplicationSession();

    expect(useSessionStore.getState().settings).toBeNull();
    expect(useWorkspaceStore.getState().state).toBeNull();
    expect(useAssetsStore.getState().loaded).toBe(false);
    expect(modals.closeAll).toHaveBeenCalled();
  });

  it('distinguishes an expired session from an unavailable backend', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response('Login required', { status: 401 }))
      .mockResolvedValueOnce(Response.json({ error: { code: 'SERVICE_UNAVAILABLE' } }, { status: 503 })));
    await expect(bootstrapApplication()).rejects.toMatchObject({ code: 'NOT_AUTHENTICATED' });
    expect(useSessionStore.getState().initializationStatus).toBe('unauthorized');
    await expect(bootstrapApplication()).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    expect(useSessionStore.getState().initializationStatus).toBe('failed');
  });

  it('times out a stalled body twice, releases the request and accepts manual retry', async () => {
    vi.useFakeTimers();
    try {
      const response = { settings: { subToken: 'fixture' }, state: { profiles: [] }, revision: 'r2' };
      const stalled = () => new Response(new ReadableStream({ start() {} }));
      const fetch = vi.fn().mockResolvedValueOnce(stalled()).mockResolvedValueOnce(stalled())
        .mockResolvedValueOnce(Response.json({ data: response }));
      vi.stubGlobal('fetch', fetch);
      const requests = [bootstrapApplication(), bootstrapApplication()];
      const failures = Promise.all(requests.map(request => expect(request).rejects.toMatchObject({ code: 'BOOTSTRAP_TIMEOUT' })));
      await vi.advanceTimersByTimeAsync(30_500);
      await failures;
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(fetch.mock.calls.every(call => call[1].signal.aborted)).toBe(true);
      await expect(bootstrapApplication()).resolves.toEqual(response);
    } finally { vi.useRealTimers(); }
  });

  it('waits past the JWKS cooldown and aborts a pending request on logout', async () => {
    vi.useFakeTimers();
    try {
      const fetch = vi.fn().mockResolvedValueOnce(Response.json({ error: {
        code: 'SERVICE_UNAVAILABLE', details: { reason: 'ACCESS_KEYS_UNAVAILABLE' },
      } }, { status: 503 })).mockResolvedValueOnce(Response.json({ data: {
        settings: { subToken: 'fixture' }, state: { profiles: [] }, revision: 'r2',
      } })).mockImplementationOnce(() => new Promise(() => {}));
      vi.stubGlobal('fetch', fetch);
      const request = bootstrapApplication();
      await vi.advanceTimersByTimeAsync(5000);
      expect(fetch).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(100);
      await expect(request).resolves.toMatchObject({ revision: 'r2' });
      const cancelled = bootstrapApplication();
      clearApplicationSession();
      await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
      expect(fetch.mock.calls[2][1].signal.aborted).toBe(true);
      expect(useSessionStore.getState().settings).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it('claims only one automatic reload in 30 seconds and skips it when storage is unavailable', () => {
    const storage = new Map<string, string>();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(100_000);
    vi.stubGlobal('window', { sessionStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: storage.set.bind(storage) } });
    expect(claimAutomaticRenewal()).toBe(true);
    clock.mockReturnValue(129_999);
    expect(claimAutomaticRenewal()).toBe(false);
    clock.mockReturnValue(130_000);
    expect(claimAutomaticRenewal()).toBe(true);
    vi.stubGlobal('window', { get sessionStorage() { throw new Error('Storage disabled'); } });
    expect(claimAutomaticRenewal()).toBe(false);
  });

  it('shares ordinary asset reads and ignores results after refresh or session clear', async () => {
    const old = Promise.withResolvers<AssetSnapshot>();
    const late = Promise.withResolvers<AssetSnapshot>();
    const latest = { nodes: [{ path: 'node.json', note: 'latest' }], templates: [] };
    const getAssets = vi.spyOn(api, 'getAssets')
      .mockReturnValueOnce(old.promise).mockResolvedValueOnce(latest).mockReturnValueOnce(late.promise);
    const { load } = useAssetsStore.getState();
    const first = load();
    const shared = load();
    expect(getAssets).toHaveBeenCalledTimes(1);
    await load(true);
    old.resolve({ nodes: [], templates: [] });
    await Promise.all([first, shared]);
    expect(useAssetsStore.getState().items).toEqual(latest);

    const afterClear = load(true);
    clearApplicationSession();
    late.resolve(latest);
    await afterClear;
    expect(useAssetsStore.getState()).toMatchObject({ loaded: false, loading: false, items: { nodes: [], templates: [] } });
  });

  it('keeps public settings with a preserved draft and clears them on session discard', async () => {
    const settings = { subToken: 'token', userLogin: 'admin', userAvatar: '' };
    vi.spyOn(api, 'bootstrap').mockResolvedValue({ settings, state: { profiles: [] }, revision: 'r1' });
    await bootstrapApplication();
    clearApplicationSession('unauthorized', true);
    expect(useSessionStore.getState()).toMatchObject({ settings, preservingDraft: true });
    clearApplicationSession('unauthorized');
    expect(useSessionStore.getState()).toMatchObject({ settings: null, preservingDraft: false });
  });
});
