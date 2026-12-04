import { create } from 'zustand';
import type { AssetSnapshot } from '../../shared';
import { api } from '../../src/api/endpoints';

const emptyAssets = (): AssetSnapshot => ({ nodes: [], templates: [] });

interface AssetsStore {
  items: AssetSnapshot;
  loaded: boolean;
  loading: boolean;
  load: (force?: boolean) => Promise<void>;
  replace: (items: AssetSnapshot) => void;
  reset: () => void;
}

let pending: Promise<void> | undefined;

export const useAssetsStore = create<AssetsStore>((set, get) => ({
  items: emptyAssets(),
  loaded: false,
  loading: false,
  async load(force = false) {
    if (!force && pending) return pending;
    if (!force && get().loaded) return;
    const request = api.getAssets()
      .then((items) => {
        if (pending === request) set({ items, loaded: true });
      })
      .catch((error: unknown) => {
        if (pending === request) throw error;
      })
      .finally(() => {
        if (pending === request) {
          pending = undefined;
          set({ loading: false });
        }
      });
    pending = request;
    set({ loading: true });
    return request;
  },
  replace(items) {
    pending = undefined;
    set({ items, loaded: true, loading: false });
  },
  reset() {
    pending = undefined;
    set({ items: emptyAssets(), loaded: false, loading: false });
  },
}));
