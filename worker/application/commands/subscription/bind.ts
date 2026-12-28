import type { WorkspaceRead } from '../../ports/workspace-store';
import { MAX_AUTO_SUBSCRIPTIONS, nodeSetSchema, type JsonAsset, type RemoteBinding, type RemoteSubscription, type WorkspaceSnapshot } from '../../../../shared';
import { parseManagedAssetPath } from '../../../domain/assets/managed-asset-path';
import { RemoteError } from '../../ports/remote-subscription';
import { saveManagedAsset } from '../assets/mutate-asset';
import { collection, convertSource, convertTemplateSource, type RemoteServices } from './refresh';

export async function bindRemote(
  services: RemoteServices,
  current: WorkspaceRead<WorkspaceSnapshot>,
  options: RemoteBinding,
  now: string,
  validateURL?: (url: string) => URL,
) {
  const { snapshot } = current;
  const { workspaceId } = snapshot;
  const vault = services.privateMetadataStore;
  const from = options.oldPath ?? options.path;
  const targetPath = parseManagedAssetPath(options.path);
  const fromPath = parseManagedAssetPath(from);
  if (!targetPath || !fromPath || targetPath.kind !== fromPath.kind) throw new Error('Invalid asset path');
  const { kind } = targetPath;
  if (kind === 'templates' && options.tagPrefix !== undefined) throw new Error('Templates do not support tagPrefix');
  const existing = snapshot.assets[kind][fromPath.entityId];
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
  let host: string;
  try {
    host = validateURL ? validateURL(target.url).host : new URL(target.url).host;
  } catch (error) {
    if (error instanceof RemoteError) throw error;
    throw new RemoteError('REMOTE_URL');
  }
  const replace = !!options.url || options.userAgent !== undefined;
  let config: RemoteSubscription;
  let content = existing?.content;
  let stats: { nodeCount: number; skippedCount: number } | undefined;

  if (kind === 'nodes') {
    const tagPrefix = options.tagPrefix ?? old?.tagPrefix ?? '';
    config = { ...old, bindingId: old?.bindingId ?? crypto.randomUUID(), host, intervalHours, tagPrefix };
    const shouldDownload = !old || replace || tagPrefix !== (old.tagPrefix ?? '');
    if (shouldDownload) {
      const result = await convertSource(services.download, target, tagPrefix);
      content = { ...collection(existing), outbounds: result.outbounds } as JsonAsset['content'];
      if (!nodeSetSchema.safeParse(content).success) throw new RemoteError('REMOTE_EMPTY');
      stats = result.stats;
      Object.assign(config, result.stats, { subscriptionInfo: result.subscriptionInfo, lastStatus: 'ok', lastUpdatedAt: now });
      delete config.lastErrorCode;
    }
    if (!content) throw new RemoteError('REMOTE_EMPTY');
  } else {
    config = {
      bindingId: old?.bindingId ?? crypto.randomUUID(),
      host,
      intervalHours,
      ...(old?.lastUpdatedAt ? { lastUpdatedAt: old.lastUpdatedAt } : {}),
      ...(old?.lastStatus ? { lastStatus: old.lastStatus } : {}),
      ...(old?.lastErrorCode ? { lastErrorCode: old.lastErrorCode } : {}),
    };
    const shouldDownload = !old || replace;
    if (shouldDownload) {
      const result = await convertTemplateSource(services.download, target);
      content = result.content as JsonAsset['content'];
      config.lastStatus = 'ok';
      config.lastUpdatedAt = now;
      delete config.lastErrorCode;
    }
    if (!content) throw new RemoteError('REMOTE_INVALID');
  }

  const saved = await saveManagedAsset(services.workspaceStore, vault, {
    ...command, createOnly: options.createOnly, asset: { path: options.path, content },
  }, { config, source: replace ? target : undefined }, current);
  return {
    success: true,
    revision: saved.revision,
    state: { profiles: saved.snapshot.profiles },
    ...(kind === 'nodes' ? { stats, subscriptionInfo: config.subscriptionInfo } : {}),
  };
}
