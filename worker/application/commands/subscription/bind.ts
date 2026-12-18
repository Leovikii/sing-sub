import type { WorkspaceRead } from '../../ports/workspace-store';
import { MAX_AUTO_SUBSCRIPTIONS, nodeSetSchema, type JsonAsset, type RemoteBinding, type RemoteSubscription, type WorkspaceSnapshot } from '../../../../shared';
import { RemoteError } from '../../ports/remote-subscription';
import { saveManagedAsset } from '../assets/mutate-asset';
import { collection, convertSource, type RemoteServices } from './refresh';

export async function bindRemote(services: RemoteServices, current: WorkspaceRead<WorkspaceSnapshot>, options: RemoteBinding, now: string) {
  const { snapshot } = current;
  const { workspaceId } = snapshot;
  const vault = services.privateMetadataStore;
  const from = options.oldPath ?? options.path;
  const existing = Object.values(snapshot.assets.nodes).find(asset => asset.path === from);
  const old = snapshot.metadata?.entities[from]?.editor?.remoteSubscription;
  const intervalHours = options.intervalHours ?? old?.intervalHours ?? 24;
  if (intervalHours) {
    const others = Object.entries(snapshot.metadata.entities).filter(([path, metadata]) => {
      const config = metadata.editor?.remoteSubscription;
      return path !== from && config?.intervalHours;
    });
    if (others.length >= MAX_AUTO_SUBSCRIPTIONS) throw new RemoteError('REMOTE_LIMIT');
  }
  const command = {
    workspaceId, expectedRevision: options.expectedRevision, revisionId: crypto.randomUUID(), createdAt: now,
    path: options.path, oldPath: options.oldPath, metadata: { note: options.note ?? existing?.note ?? '' },
  };
  const target = options.url ? { url: options.url, userAgent: options.userAgent } :
    old ? await vault.source(workspaceId, from, old.bindingId) : null;
  if (!target) throw new RemoteError('REMOTE_CREDENTIAL');
  if (options.userAgent !== undefined) target.userAgent = options.userAgent;
  const host = new URL(target.url).host;
  const tagPrefix = options.tagPrefix ?? old?.tagPrefix ?? '';
  const config: RemoteSubscription = { ...old, bindingId: old?.bindingId ?? crypto.randomUUID(), host,
    intervalHours, tagPrefix };
  const replace = !!options.url || options.userAgent !== undefined;
  const shouldDownload = !old || replace || tagPrefix !== (old.tagPrefix ?? '');
  const result = shouldDownload ? await convertSource(services.download, target, tagPrefix) : undefined;
  let content = existing?.content;
  if (result) {
    content = { ...collection(existing), outbounds: result.outbounds } as JsonAsset['content'];
    if (!nodeSetSchema.safeParse(content).success) throw new RemoteError('REMOTE_EMPTY');
    Object.assign(config, result.stats, { subscriptionInfo: result.subscriptionInfo, lastStatus: 'ok', lastUpdatedAt: now });
    delete config.lastErrorCode;
  }
  if (!content) throw new RemoteError('REMOTE_EMPTY');
  const saved = await saveManagedAsset(services.workspaceStore, vault, {
    ...command, createOnly: options.createOnly, asset: { path: options.path, content },
  }, { config, source: replace ? target : undefined }, current);
  return { success: true, revision: saved.revision, state: { profiles: saved.snapshot.profiles },
    stats: result?.stats, subscriptionInfo: config.subscriptionInfo };
}
