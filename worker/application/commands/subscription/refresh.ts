import type { JsonAsset, RefreshSummary, RemoteSubscription, WorkspaceSnapshot } from '../../../../shared';
import { canonicalJson } from '../../../domain/revisions/canonical-json';
import { convertSubscription, EmptySubscriptionError } from '../../../domain/subscription/converter';
import { InvalidRemoteTemplateError, parseRemoteTemplate } from '../../../domain/subscription/template';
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

export async function convertTemplateSource(download: Downloader, source: RemoteSource) {
  try {
    const input = await download(source);
    return { content: parseRemoteTemplate(input.rawText) };
  } catch (error) {
    if (error instanceof InvalidRemoteTemplateError) throw new RemoteError('REMOTE_INVALID');
    throw error;
  }
}

type ConvertedResult =
  | ({ kind: 'nodes' } & Awaited<ReturnType<typeof convertSource>>)
  | ({ kind: 'templates' } & Awaited<ReturnType<typeof convertTemplateSource>>);

export async function refreshRemote(services: RemoteServices, workspaceId: string, now: string,
  manual?: { expectedRevision: string } & ({ path: string } | { kind: 'nodes' | 'templates' }), cached?: Map<string, Promise<ConvertedResult>>,
  loaded?: WorkspaceRead<WorkspaceSnapshot>): Promise<{
    revision: string;
    snapshot: WorkspaceSnapshot;
    summary?: RefreshSummary;
    stats?: { nodeCount: number; skippedCount: number };
    subscriptionInfo?: RemoteSubscription['subscriptionInfo'];
  }> {
  const { workspaceStore, privateMetadataStore: vault, download } = services;
  const { snapshot, revision, headEtag, undo } = loaded ?? await workspaceStore.read(workspaceId);
  if (manual && manual.expectedRevision !== revision) throw new WorkspaceConflictError(manual.expectedRevision, revision);
  const single = manual && 'path' in manual ? manual.path : undefined;
  const batch = manual && 'kind' in manual ? manual.kind : undefined;
  const candidates = (['nodes', 'templates'] as const).flatMap(kind =>
    Object.values(snapshot.assets[kind])
      .filter(asset => (!manual || batch === kind || single === asset.path) && snapshot.metadata?.entities[asset.path]?.editor?.remoteSubscription)
      .map(asset => ({ kind, asset })));
  const summary = batch ? { total: candidates.length, updated: 0, unchanged: 0, failed: 0, deferred: 0 } : undefined;
  if (single && !candidates.length) throw new AssetNotFoundError(single);
  if (!candidates.length) return { revision, snapshot, summary };
  const states = await vault.observations(workspaceId);
  const due = candidates.map(({ kind, asset }) => {
    const editor = snapshot.metadata!.entities[asset.path].editor!;
    const config = observed(editor.remoteSubscription!, states);
    const last = config.lastCheckedAt ?? config.lastUpdatedAt;
    const waitHours = config.lastStatus === 'error' ? Math.min(config.intervalHours, 24) : config.intervalHours;
    return { kind, asset, editor, config, dueAt: (last ? Date.parse(last) : 0) + waitHours * 3600000 };
  }).filter(item => manual || (item.config.intervalHours && item.dueAt - 3600000 <= Date.parse(now)))
    .sort((a, b) => a.dueAt - b.dueAt);
  if (!due.length) return { revision, snapshot };
  const loadSource = await vault.sourceLoader(workspaceId);
  const fetched = cached ?? new Map<string, Promise<ConvertedResult>>();
  const updates: Record<string, RemoteSubscription> = {};
  let updated = 0;
  let failure: RemoteError | undefined;
  let details: Pick<Awaited<ReturnType<typeof convertSource>>, 'stats' | 'subscriptionInfo'> | undefined;
  let exhausted = false;
  const queue = due.values();
  async function run() {
    while (!exhausted) {
      const nextItem = queue.next();
      if (nextItem.done) return;
      const { kind, asset, editor, config } = nextItem.value;
      const id = config.bindingId;
      try {
        const key = JSON.stringify([kind, asset.path, id, config.tagPrefix ?? '']);
        if (cached && !cached.has(key)) continue;
        if (!fetched.has(key)) {
          fetched.set(key, loadSource(asset.path, id).then(async source =>
            kind === 'nodes'
              ? { kind: 'nodes' as const, ...await convertSource(download, source, config.tagPrefix) }
              : { kind: 'templates' as const, ...await convertTemplateSource(download, source) }));
        }
        const result = await fetched.get(key)!;
        if (result.kind === 'nodes') {
          if (single) details = { stats: result.stats, subscriptionInfo: result.subscriptionInfo };
          const old = collection(asset);
          const next: RemoteSubscription = { ...config, ...result.stats, subscriptionInfo: result.subscriptionInfo, lastStatus: 'ok', lastCheckedAt: now };
          delete next.lastErrorCode;
          updates[id] = next;
          if (canonicalJson(old.outbounds) === canonicalJson(result.outbounds)) continue;
          asset.content = { ...old, outbounds: result.outbounds } as JsonAsset['content'];
          asset.updatedAt = now;
          snapshot.metadata!.entities[asset.path].updatedAt = now;
          const persisted = { ...next, lastUpdatedAt: now };
          delete persisted.lastCheckedAt;
          editor.remoteSubscription = persisted;
        } else {
          const next: RemoteSubscription = {
            bindingId: config.bindingId,
            intervalHours: config.intervalHours,
            host: config.host,
            ...(config.lastUpdatedAt ? { lastUpdatedAt: config.lastUpdatedAt } : {}),
            lastStatus: 'ok',
            lastCheckedAt: now,
          };
          updates[id] = next;
          if (canonicalJson(asset.content) === canonicalJson(result.content)) continue;
          asset.content = result.content as JsonAsset['content'];
          asset.updatedAt = now;
          snapshot.metadata!.entities[asset.path].updatedAt = now;
          const persisted = { ...next, lastUpdatedAt: now };
          delete persisted.lastCheckedAt;
          editor.remoteSubscription = persisted;
        }
        updated++;
      } catch (error) {
        if (error instanceof DownloadBudgetExceeded) {
          // Deferred entries stay due. Other in-flight results still participate in the CAS.
          if (cached) continue;
          exhausted = true;
          return;
        }
        if (summary) summary.failed++;
        failure = error instanceof RemoteError ? error : new RemoteError('REMOTE_FETCH');
        updates[id] = { ...config, lastCheckedAt: now, lastStatus: 'error', lastErrorCode: failure.code };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, due.length) }, run));
  if (updated) {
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
      if (!updated) throw error;
      console.warn('Subscription observations unavailable after commit');
    }
  }
  if (single && failure) throw failure;
  if (summary) {
    summary.updated = updated;
    const checked = Object.keys(updates).length;
    summary.unchanged = checked - updated - summary.failed;
    summary.deferred = summary.total - checked;
  }
  return { revision: snapshot.revisionId, snapshot, summary, ...details };
}
