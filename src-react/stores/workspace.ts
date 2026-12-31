import { create } from 'zustand';
import type { StateData } from '../../shared';

interface WorkspaceStore {
  offline: boolean;
  revision: string | null;
  state: StateData | null;
  replace: (state: StateData | null, revision?: string | null) => void;
  accept: (expected: string, revision: string, state?: StateData) => boolean;
  clear: () => void;
}

export const useWorkspaceStore = create<WorkspaceStore>((set, get) => ({
  offline: navigator.onLine === false,
  revision: null,
  state: null,
  replace: (state, revision) => set((current) => ({
    state,
    revision: revision === undefined ? current.revision : revision,
  })),
  accept(expected, revision, state) {
    if (get().revision !== expected) return false;
    get().replace(state ?? get().state, revision);
    return true;
  },
  clear: () => set({ revision: null, state: null }),
}));
