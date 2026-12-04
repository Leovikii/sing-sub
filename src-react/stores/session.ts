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

export const useSessionStore = create<SessionStore>((set) => ({
  settings: null,
  initializationStatus: 'idle',
  loading: false,

  async bootstrap() {
    if (bootstrapPromise) return bootstrapPromise;

    set({ initializationStatus: 'loading' });
    bootstrapPromise = api.bootstrap()
      .then((result) => {
        set({
          settings: result.settings,
          initializationStatus: 'ready',
        });
        return result;
      })
      .catch((error: unknown) => {
        set({ settings: null, initializationStatus: 'failed' });
        throw error;
      })
      .finally(() => {
        bootstrapPromise = null;
      });

    return bootstrapPromise;
  },

  async saveSettings(request) {
    set({ loading: true });
    try {
      const result = await api.saveSettings(request);
      set({ settings: result });
      return result;
    } finally {
      set({ loading: false });
    }
  },

  clear() {
    set({
      settings: null,
      initializationStatus: 'failed',
      loading: false,
    });
  },
}));
