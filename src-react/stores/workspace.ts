import { create } from 'zustand';
import type { StateData } from '../../shared';

interface WorkspaceStore {
  revision: string | null;
  state: StateData | null;
  dirty: boolean;
  replace: (state: StateData | null, revision?: string | null) => void;
  accept: (expected: string, revision: string, state?: StateData) => boolean;
  setDirty: (dirty: boolean) => void;
  clear: () => void;
}

export const useWorkspaceStore = create<WorkspaceStore>((set, get) => ({
  revision: null,
  state: null,
  dirty: false,
  replace: (state, revision) => set((current) => ({
    state,
    revision: revision === undefined ? current.revision : revision,
    dirty: false,
  })),
  setDirty: (dirty) => set({ dirty }),
  accept(expected, revision, state) {
    if (get().revision !== expected) return false;
    get().replace(state ?? get().state, revision);
    return true;
  },
  clear: () => set({ revision: null, state: null, dirty: false }),
}));
