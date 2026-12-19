import { create } from 'zustand';
import type { BootstrapResult, WorkspaceSettingsResult, PublicUserSettings, ResetSubscriptionTokenRequest } from '../../shared';
import { api } from '../../src/api/endpoints';
import { ApiClientError } from '../../src/api/client';

type InitializationStatus = 'idle' | 'loading' | 'ready' | 'failed' | 'unauthorized';

interface SessionStore {
  failure: ApiClientError | null;
  settings: PublicUserSettings | null;
  initializationStatus: InitializationStatus;
  loading: boolean;
  preservingDraft: boolean;
  bootstrap: () => Promise<BootstrapResult>;
  resetSubscriptionToken: (request: ResetSubscriptionTokenRequest) => Promise<WorkspaceSettingsResult>;
  clear: (status?: 'unauthorized' | 'failed', preserveDraft?: boolean) => void;
}

let bootstrapController: AbortController | undefined;

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(signal.reason);
    }, { once: true });
  });
}

async function initialize(session: AbortSignal): Promise<BootstrapResult> {
  for (let attempt = 0; ; attempt++) {
    session.throwIfAborted();
    const timeout = new AbortController();
    const signal = AbortSignal.any([session, timeout.signal]);
    const timer = setTimeout(() => timeout.abort(new ApiClientError('Timeout', 408, 'BOOTSTRAP_TIMEOUT')), 15_000);
    try {
      return await Promise.race([
        api.bootstrap(signal),
        new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })),
      ]);
    } catch (error) {
      if (error instanceof ApiClientError && error.code === 'NOT_AUTHENTICATED') throw error;
      session.throwIfAborted();
      const cause = timeout.signal.aborted ? timeout.signal.reason : error;
      const keys = cause instanceof ApiClientError && cause.details?.reason === 'ACCESS_KEYS_UNAVAILABLE';
      if (attempt || !(cause instanceof TypeError || timeout.signal.aborted || keys)) throw cause;
      clearTimeout(timer);
      await delay(keys ? 5100 : 500, session);
    } finally {
      clearTimeout(timer);
    }
  }
}

let bootstrapPromise: Promise<BootstrapResult> | null = null;

export const useSessionStore = create<SessionStore>((set, get) => ({
  failure: null,
  settings: null,
  initializationStatus: 'idle',
  loading: false,
  preservingDraft: false,

  async bootstrap() {
    if (bootstrapPromise) return bootstrapPromise;

    if (!get().preservingDraft) set({ initializationStatus: 'loading' });
    bootstrapController = new AbortController();
    const pending = initialize(bootstrapController.signal)
      .then((result) => {
        if (bootstrapPromise !== pending) throw new DOMException('Session changed', 'AbortError');
        set({
          failure: null, settings: result.settings,
          initializationStatus: 'ready',
          preservingDraft: false,
        });
        return result;
      })
      .catch((error: unknown) => {
        if (bootstrapPromise === pending) {
          set({ failure: error instanceof ApiClientError ? error : null });
          if (get().preservingDraft) throw error;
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

  async resetSubscriptionToken(request) {
    if (get().loading) throw new Error('Settings update already in progress');
    set({ loading: true });
    try {
      const result = await api.resetSubscriptionToken(request);
      if (get().initializationStatus !== 'ready') throw new DOMException('Session changed', 'AbortError');
      set({ settings: result });
      return result;
    } finally {
      set({ loading: false });
    }
  },

  clear(status = 'failed', preservingDraft = false) {
    bootstrapController?.abort(status === 'unauthorized' ? new ApiClientError('Session expired', 401, 'NOT_AUTHENTICATED') : undefined);
    bootstrapController = undefined;
    bootstrapPromise = null;
    set({
      failure: null,
      settings: preservingDraft ? get().settings : null,
      initializationStatus: status,
      preservingDraft,
      loading: false,
    });
  },
}));
