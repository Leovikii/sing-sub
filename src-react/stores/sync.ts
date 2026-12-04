import { create } from 'zustand';
import type {
  GithubSyncConnectionRequest,
  SyncOperationRequest,
  SyncOperationResult,
  SyncStatusResult,
} from '../../shared';
import { api } from '../../src/api/endpoints';

interface SyncStore {
  status: SyncStatusResult | null;
  loading: boolean;
  operating: boolean;
  load: (force?: boolean) => Promise<SyncStatusResult>;
  connect: (request: GithubSyncConnectionRequest) => Promise<SyncStatusResult>;
  disconnect: () => Promise<SyncStatusResult>;
  run: (direction: 'push' | 'pull', request: SyncOperationRequest) => Promise<SyncOperationResult>;
  reset: () => void;
}

let loadPromise: Promise<SyncStatusResult> | null = null;

export const useSyncStore = create<SyncStore>((set, get) => ({
  status: null,
  loading: false,
  operating: false,

  async load(force = false) {
    if (!force && loadPromise) return loadPromise;
    if (!force && get().status) return get().status as SyncStatusResult;
    set({ loading: true });
    loadPromise = api.getGithubSync()
      .then((status) => {
        set({ status });
        return status;
      })
      .finally(() => {
        set({ loading: false });
        loadPromise = null;
      });
    return loadPromise;
  },

  async connect(request) {
    set({ operating: true });
    try {
      await api.connectGithubSync(request);
      return await get().load(true);
    } finally {
      set({ operating: false });
    }
  },

  async disconnect() {
    set({ operating: true });
    try {
      await api.disconnectGithubSync();
      return await get().load(true);
    } finally {
      set({ operating: false });
    }
  },

  async run(direction, request) {
    set({ operating: true });
    try {
      const result = direction === 'push'
        ? await api.pushGithubSync(request)
        : await api.pullGithubSync(request);
      await get().load(true);
      return result;
    } finally {
      set({ operating: false });
    }
  },

  reset: () => set({ status: null, loading: false, operating: false }),
}));
