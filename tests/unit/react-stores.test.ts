import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../src/api/endpoints';
import { bootstrapApplication, clearApplicationSession } from '../../src-react/app/session';
import { useAssetsStore } from '../../src-react/stores/assets';
import { useSessionStore } from '../../src-react/stores/session';
import { useSyncStore } from '../../src-react/stores/sync';
import { useWorkspaceStore } from '../../src-react/stores/workspace';
import type { AssetSnapshot, SyncOperationResult, SyncStatusResult } from '../../shared';

afterEach(() => {
  clearApplicationSession();
  vi.restoreAllMocks();
});

describe('React application stores', () => {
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
      dirty: false,
    });
  });

  it('clears all cross-page state on logout or unauthorized responses', () => {
    useWorkspaceStore.getState().replace({ profiles: [] }, 'revision-2');
    useAssetsStore.getState().replace({ nodes: [], templates: [] });

    clearApplicationSession();

    expect(useSessionStore.getState().settings).toBeNull();
    expect(useWorkspaceStore.getState().state).toBeNull();
    expect(useAssetsStore.getState().loaded).toBe(false);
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

  it('keeps the newest sync status and returns committed writes independently of status reads', async () => {
    const old = Promise.withResolvers<SyncStatusResult>();
    const current = Promise.withResolvers<SyncStatusResult>();
    const changes = { added: [], modified: [], deleted: [] };
    const status: SyncStatusResult = {
      connected: true, status: 'synced', local: { revision: 'r2', contentHash: 'hash', changedFromBase: false, changes },
      sameContent: true, canPush: false, canPull: false, requiresResolution: false,
    };
    const getSync = vi.spyOn(api, 'getGithubSync').mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    const { load, run } = useSyncStore.getState();
    const older = load();
    const newer = load(true);
    old.resolve({ ...status, connected: false });
    await older;
    expect(useSyncStore.getState()).toMatchObject({ status: null, loading: true });
    current.resolve(status);
    await newer;
    expect(useSyncStore.getState().status).toBe(status);
    const result: SyncOperationResult = { action: 'pushed', revision: 'r3', remoteRevision: 'g1', contentHash: 'hash', changes };
    vi.spyOn(api, 'pushGithubSync').mockResolvedValue(result);
    await expect(run('push', { expectedRevision: 'r2', resolution: 'safe' })).resolves.toBe(result);
    expect(getSync).toHaveBeenCalledTimes(2);
    expect(useSyncStore.getState().status).toBeNull();
  });
});
