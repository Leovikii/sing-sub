import { modals } from '@mantine/modals';
import { useLayoutEffect } from 'react';
import type { BootstrapResult } from '../../shared';
import { invalidateApiSession, onApiUnauthorized } from '../../src/api/client';
import { useAssetsStore } from '../stores/assets';
import { useSessionStore } from '../stores/session';
import { useSyncStore } from '../stores/sync';
import { useWorkspaceStore } from '../stores/workspace';

const activeDrafts = new Set<object>();

export function useSessionDraft(dirty: boolean) {
  useLayoutEffect(() => {
    if (!dirty) return;
    const draft = {};
    activeDrafts.add(draft);
    return () => { activeDrafts.delete(draft); };
  }, [dirty]);
}

export function claimAutomaticRenewal(): boolean {
  try {
    const now = Date.now();
    const storage = window.sessionStorage;
    const key = 'sing-sub.access-renewed-at';
    const previous = storage.getItem(key);
    if (previous !== null && now - Number(previous) < 30_000) return false;
    storage.setItem(key, String(now));
    return true;
  } catch {
    return false;
  }
}

function applyBootstrap(result: BootstrapResult) {
  useWorkspaceStore.getState().replace(result.state, result.revision);
}

export async function bootstrapApplication(): Promise<BootstrapResult> {
  const result = await useSessionStore.getState().bootstrap();
  if (useSessionStore.getState().initializationStatus === 'ready') applyBootstrap(result);
  return result;
}

export function clearApplicationSession(status: 'failed' | 'unauthorized' = 'failed', preserveDraft = false) {
  invalidateApiSession();
  modals.closeAll();
  useSessionStore.getState().clear(status, preserveDraft);
  if (preserveDraft) return;
  useWorkspaceStore.getState().clear();
  useAssetsStore.getState().reset();
  useSyncStore.getState().reset();
}

onApiUnauthorized(() => {
  const { initializationStatus, preservingDraft } = useSessionStore.getState();
  if (initializationStatus !== 'unauthorized') clearApplicationSession('unauthorized', preservingDraft || activeDrafts.size > 0);
});
