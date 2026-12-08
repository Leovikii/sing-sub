import { create } from 'zustand';
import type { BootstrapResult, WorkspaceSettingsResult, PublicUserSettings, UpdateSettingsRequest } from '../../shared';
import { api } from '../../src/api/endpoints';
import { ApiClientError } from '../../src/api/client';

type InitializationStatus = 'idle' | 'loading' | 'ready' | 'failed' | 'unauthorized';

interface SessionStore {
  settings: PublicUserSettings | null;
  initializationStatus: InitializationStatus;
  loading: boolean;
  preservingDraft: boolean;
  bootstrap: () => Promise<BootstrapResult>;
  saveSettings: (request: UpdateSettingsRequest) => Promise<WorkspaceSettingsResult>;
  clear: (status?: 'unauthorized' | 'failed', preserveDraft?: boolean) => void;
}

let bootstrapPromise: Promise<BootstrapResult> | null = null;

export const useSessionStore = create<SessionStore>((set, get) => ({
  settings: null,
  initializationStatus: 'idle',
  loading: false,
  preservingDraft: false,

  async bootstrap() {
    if (bootstrapPromise) return bootstrapPromise;

    if (!get().preservingDraft) set({ initializationStatus: 'loading' });
    const pending = api.bootstrap()
      .then((result) => {
        if (bootstrapPromise !== pending) throw new DOMException('Session changed', 'AbortError');
        set({
          settings: result.settings,
          initializationStatus: 'ready',
          preservingDraft: false,
        });
        return result;
      })
      .catch((error: unknown) => {
        if (bootstrapPromise === pending && !get().preservingDraft) {
          const unauthorized = error instanceof ApiClientError && error.code === 'NOT_AUTHENTICATED';
          set({ settings: null, initializationStatus: unauthorized ? 'unauthorized' : 'failed' });
        }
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

  clear(status = 'failed', preservingDraft = false) {
    bootstrapPromise = null;
    set({
      settings: preservingDraft ? get().settings : null,
      initializationStatus: status,
      preservingDraft,
      loading: false,
    });
  },
}));
