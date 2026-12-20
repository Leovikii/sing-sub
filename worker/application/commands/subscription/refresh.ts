import type { JsonAsset, RemoteSubscription, WorkspaceSnapshot } from '../../../../shared';
import { canonicalJson } from '../../../domain/revisions/canonical-json';
import { convertSubscription, EmptySubscriptionError } from '../../../domain/subscription/converter';
import { WorkspaceConflictError } from '../../errors/workspace-conflict';
import { DownloadBudgetExceeded, RemoteError, type Download, type Downloader, type RemoteStore, type RemoteSource } from '../../ports/remote-subscription';
import type { WorkspaceRead, WorkspaceStore } from '../../ports/workspace-store';
import { AssetNotFoundError } from '../../errors/asset-errors';

export interface RemoteServices {
  workspaceStore: WorkspaceStore<WorkspaceSnapshot>;
  privateMetadataStore: RemoteStore;
  download: Downloader;
}

export function observed(config: RemoteSubscription, states: Record<string, RemoteSubscription>) {
  const state = states[config.bindingId];
  if (!state || (state.lastCheckedAt ?? '') < (config.lastUpdatedAt ?? '')) return config;
  const { lastCheckedAt, lastStatus, lastErrorCode, subscriptionInfo, nodeCount, skippedCount } = state;
  return { ...config, lastCheckedAt, lastStatus, lastErrorCode, subscriptionInfo, nodeCount, skippedCount };
}

export function collection(asset?: JsonAsset) {
  const content = asset?.content;
  if (!content || typeof content !== 'object' || Array.isArray(content) || 'type' in content || 'tag' in content) return { inbounds: [], outbounds: [] };
  return { ...content, inbounds: Array.isArray(content.inbounds) ? content.inbounds : [],
    outbounds: Array.isArray(content.outbounds) ? content.outbounds : [] };
}

export async function convertSource(download: Downloader, source: RemoteSource | { rawText: string }, prefix?: string) {
  try {
    const input: Download = 'rawText' in source ? source : await download(source);
    const { outbounds, stats } = convertSubscription(input.rawText, prefix);
    return { outbounds, stats, subscriptionInfo: input.subscriptionInfo };
  } catch (error) {
    if (error instanceof EmptySubscriptionError) throw new RemoteError('REMOTE_EMPTY');
    throw error;
  }
}

export async function refreshRemote(services: RemoteServices, workspaceId: string, now: string,
  manual?: { path: string; expectedRevision: string }, cached?: Map<string, Promise<Awaited<ReturnType<typeof convertSource>>>>,
  loaded?: WorkspaceRead<WorkspaceSnapshot>): Promise<{
    revision: string; stats?: { nodeCount: number; skippedCount: number }; subscriptionInfo?: RemoteSubscription['subscriptionInfo'];
  }> {
  const { workspaceStore, privateMetadataStore: vault, download } = services;
  const { snapshot, revision, headEtag, undo } = loaded ?? await workspaceStore.read(workspaceId);
  if (manual && manual.expectedRevision !== revision) throw new WorkspaceConflictError(manual.expectedRevision, revision);
  const candidates = Object.values(snapshot.assets.nodes).filter(asset =>
    (!manual || manual.path === asset.path) && snapshot.metadata?.entities[asset.path]?.editor?.remoteSubscription);
  if (manual && !candidates.length) throw new AssetNotFoundError(manual.path);
  if (!candidates.length) return { revision };
  const states = await vault.observations(workspaceId);
  const due = candidates.map(asset => {
    const editor = snapshot.metadata!.entities[asset.path].editor!;
    const config = observed(editor.remoteSubscription!, states);
    const last = config.lastCheckedAt ?? config.lastUpdatedAt;
    return { asset, editor, config, dueAt: (last ? Date.parse(last) : 0) + config.intervalHours * 3600000 };
  }).filter(item => manual || (item.config.intervalHours && item.dueAt - 3600000 <= Date.parse(now)))
    .sort((a, b) => a.dueAt - b.dueAt);
  const fetched = cached ?? new Map<string, Promise<Awaited<ReturnType<typeof convertSource>>>>();
  const updates: Record<string, RemoteSubscription> = {};
  let changed = false;
  let failure: RemoteError | undefined;
  let details: Pick<Awaited<ReturnType<typeof convertSource>>, 'stats' | 'subscriptionInfo'> | undefined;
  let exhausted = false;
  const queue = due.values();
  async function run() {
    while (!exhausted) {
      const nextItem = queue.next();
      if (nextItem.done) return;
      const { asset, editor, config } = nextItem.value;
      const id = config.bindingId;
      try {
        const key = JSON.stringify([asset.path, id, config.tagPrefix]);
        if (cached && !cached.has(key)) continue;
        if (!fetched.has(key)) {
          fetched.set(key, vault.source(workspaceId, asset.path, id).then(source => convertSource(download, source, config.tagPrefix)));
        }
        const { outbounds, stats, subscriptionInfo } = await fetched.get(key)!;
        if (manual) details = { stats, subscriptionInfo };
        const old = collection(asset);
        const next: RemoteSubscription = { ...config, ...stats, subscriptionInfo, lastStatus: 'ok', lastCheckedAt: now };
        delete next.lastErrorCode;
        updates[id] = next;
        if (canonicalJson(old.outbounds) === canonicalJson(outbounds)) continue;
        asset.content = { ...old, outbounds } as JsonAsset['content'];
        asset.updatedAt = now;
        snapshot.metadata!.entities[asset.path].updatedAt = now;
        const persisted = { ...next, lastUpdatedAt: now };
        delete persisted.lastCheckedAt;
        editor.remoteSubscription = persisted;
        changed = true;
      } catch (error) {
        if (error instanceof DownloadBudgetExceeded) {
          // Deferred entries stay due. Other in-flight results still participate in the CAS.
          if (cached) continue;
          exhausted = true;
          return;
        }
        failure = error instanceof RemoteError ? error : new RemoteError('REMOTE_FETCH');
        updates[id] = { ...config, lastCheckedAt: now, lastStatus: 'error', lastErrorCode: failure.code };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, due.length) }, run));
  if (changed) {
    snapshot.createdAt = now;
    snapshot.previousRevisionId = revision;
    snapshot.revisionId = crypto.randomUUID();
    try {
      await workspaceStore.publish({ workspaceId, expectedRevision: revision, expectedHeadEtag: headEtag, preserveUndo: undo ?? null, snapshot });
    } catch (error) {
      if (!manual && !cached && error instanceof WorkspaceConflictError) return refreshRemote(services, workspaceId, now, undefined, fetched);
      throw error;
    }
  }
  if (Object.keys(updates).length) {
    try { await vault.observe(workspaceId, updates); }
    catch (error) {
      if (!changed) throw error;
      console.warn('Subscription observations unavailable after commit');
    }
  }
  if (manual && failure) throw failure;
  return { revision: snapshot.revisionId, ...details };
}
