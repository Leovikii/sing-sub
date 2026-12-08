import { create } from 'zustand';
import type {
  GithubSyncConnectionRequest,
  GithubSyncConnectionResult,
  SyncOperationRequest,
  SyncOperationResult,
  SyncStatusResult,
} from '../../shared';
import { api } from '../../src/api/endpoints';
import { useWorkspaceStore } from './workspace';

interface SyncStore {
  status: SyncStatusResult | null;
  loading: boolean;
  operating: boolean;
  load: (force?: boolean) => Promise<SyncStatusResult>;
  connect: (request: GithubSyncConnectionRequest) => Promise<GithubSyncConnectionResult>;
  disconnect: () => Promise<GithubSyncConnectionResult>;
  run: (direction: 'push' | 'pull', request: SyncOperationRequest) => Promise<SyncOperationResult>;
  reset: () => void;
}

let loadPromise: Promise<SyncStatusResult> | undefined;
let activeOperation: symbol | undefined;

function invalidateStatus() {
  loadPromise = undefined;
  useSyncStore.setState({ status: null, loading: false });
}

async function mutate<T>(operation: () => Promise<T>): Promise<T> {
  if (activeOperation) throw new Error('Sync operation already in progress');
  const token = Symbol();
  activeOperation = token;
  useSyncStore.setState({ operating: true });
  try {
    const result = await operation();
    if (activeOperation === token) invalidateStatus();
    return result;
  } finally {
    if (activeOperation === token) {
      activeOperation = undefined;
      useSyncStore.setState({ operating: false });
    }
  }
}

export const useSyncStore = create<SyncStore>((set, get) => ({
  status: null,
  loading: false,
  operating: false,

  async load(force = false) {
    if (!force && loadPromise) return loadPromise;
    const cached = get().status;
    if (!force && cached) return cached;
    const request = api.getGithubSync()
      .then((status) => {
        if (loadPromise === request) set({ status });
        return status;
      })
      .finally(() => {
        if (loadPromise === request) {
          loadPromise = undefined;
          set({ loading: false });
        }
      });
    loadPromise = request;
    set({ loading: true });
    return request;
  },

  connect: request => mutate(() => api.connectGithubSync(request)),

  disconnect: () => mutate(() => api.disconnectGithubSync()),

  run: (direction, request) => mutate(() => direction === 'push'
    ? api.pushGithubSync(request)
    : api.pullGithubSync(request)),

  reset() {
    loadPromise = undefined;
    activeOperation = undefined;
    set({ status: null, loading: false, operating: false });
  },
}));

useWorkspaceStore.subscribe((state, previous) => {
  if (state.revision !== previous.revision) invalidateStatus();
});
