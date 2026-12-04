import { create } from 'zustand';
import type { BootstrapResult, WorkspaceSettingsResult, PublicUserSettings, UpdateSettingsRequest } from '../../shared';
import { api } from '../../src/api/endpoints';

type InitializationStatus = 'idle' | 'loading' | 'ready' | 'failed';

interface SessionStore {
  settings: PublicUserSettings | null;
  initializationStatus: InitializationStatus;
  loading: boolean;
  bootstrap: () => Promise<BootstrapResult>;
  saveSettings: (request: UpdateSettingsRequest) => Promise<WorkspaceSettingsResult>;
  clear: () => void;
}

let bootstrapPromise: Promise<BootstrapResult> | null = null;

export const useSessionStore = create<SessionStore>((set, get) => ({
  settings: null,
  initializationStatus: 'idle',
  loading: false,

  async bootstrap() {
    if (bootstrapPromise) return bootstrapPromise;

    set({ initializationStatus: 'loading' });
    const pending = api.bootstrap()
      .then((result) => {
        if (bootstrapPromise !== pending) throw new DOMException('Session changed', 'AbortError');
        set({
          settings: result.settings,
          initializationStatus: 'ready',
        });
        return result;
      })
      .catch((error: unknown) => {
        if (bootstrapPromise === pending) set({ settings: null, initializationStatus: 'failed' });
        throw error;
      })
      .finally(() => {
        if (bootstrapPromise === pending) bootstrapPromise = null;
      });

    bootstrapPromise = pending;
    return pending;
  },

  async saveSettings(request) {
    if (get().loading) throw new Error('Settings update already in progress');
    set({ loading: true });
    try {
      const result = await api.saveSettings(request);
      if (get().initializationStatus !== 'ready') throw new DOMException('Session changed', 'AbortError');
      set({ settings: result });
      return result;
    } finally {
      set({ loading: false });
    }
  },

  clear() {
    bootstrapPromise = null;
    set({
      settings: null,
      initializationStatus: 'failed',
      loading: false,
    });
  },
}));
