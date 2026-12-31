import { z } from 'zod';
import { isPureAssetContent, nodeSetSchema, remoteSubscriptionSchema, type JsonAsset } from '../../shared';
import { parseStrictJson } from '../../shared/strict-json';
import { bindRemote } from '../application/commands/subscription/bind';
import { saveManagedAsset } from '../application/commands/assets/mutate-asset';
import { convertSource, convertTemplateSource, refreshRemote } from '../application/commands/subscription/refresh';
import { WorkspaceConflictError } from '../application/errors/workspace-conflict';
import { AssetNotFoundError } from '../application/errors/asset-errors';
import { createPrimaryWorkspaceServices } from '../composition/primary-workspace-services';
import { parseManagedAssetPath } from '../domain/assets/managed-asset-path';
import { requireAccess, requirePrimaryWorkspaceAuth } from '../http/authenticate';
import { fetchSubscription, publicTarget, scheduledDownloader } from '../infrastructure/subscription/fetch';
import { errorResponse, jsonResponse } from '../lib/security';
import type { Env } from '../types';

const managedPath = z.string().regex(/^sing-sub\/(nodes|templates)\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.json$/);
const write = z.strictObject({ path: managedPath, expectedRevision: z.string().min(1) });
const refresh = z.union([write, z.strictObject({ kind: z.enum(['nodes', 'templates']), expectedRevision: write.shape.expectedRevision })]);
const source = {
  url: z.string().min(1).max(8192).optional(),
  userAgent: z.string().regex(/^[\x20-\x7e]{0,256}$/).optional(),
  tagPrefix: remoteSubscriptionSchema.shape.tagPrefix,
};
const preview = z.strictObject({
  kind: z.enum(['nodes', 'templates']).optional(),
  ...source,
  path: managedPath.optional(),
  rawText: z.string().max(2097152).optional(),
});
const edit = write.extend({ oldPath: managedPath.optional(), note: z.string().optional() });
const bind = edit.extend({
  ...source,
  intervalHours: remoteSubscriptionSchema.shape.intervalHours.optional(),
  createOnly: z.boolean().optional(),
});
const detach = edit.extend({ content: z.string().max(2097152).optional() });
const invalid = () => errorResponse('Invalid remote asset request', 400, 'VALIDATION_FAILED');

export async function handleRemoteAssets(request: Request, env: Env) {
  const denied = await requireAccess(request, env);
  if (denied) return denied;
  const route = new URL(request.url).pathname;
  const input = await request.json().catch(() => null);
  const now = new Date().toISOString();

  if (route === '/api/assets/remote/preview' && request.method === 'POST') {
    const parsed = preview.safeParse(input);
    if (!parsed.success) return invalid();
    const { kind: requestedKind, rawText, path, url, userAgent, tagPrefix } = parsed.data;
    if (rawText !== undefined) {
      if (url || requestedKind === 'templates' || path?.startsWith('sing-sub/templates/') ||
          new TextEncoder().encode(rawText).length > 2097152) return invalid();
      return jsonResponse(await convertSource(fetchSubscription, { rawText }, tagPrefix));
    }
    const auth = await requirePrimaryWorkspaceAuth(request, env);
    if (auth instanceof Response) return auth;
    const targetPath = path ? parseManagedAssetPath(path) : null;
    if (path && !targetPath) return invalid();
    const kind = targetPath?.kind ?? requestedKind ?? 'nodes';
    if (requestedKind && targetPath && requestedKind !== targetPath.kind) return invalid();
    if (kind === 'templates' && tagPrefix !== undefined) return invalid();
    const config = path ? auth.snapshot.metadata?.entities[path]?.editor?.remoteSubscription : undefined;
    const services = createPrimaryWorkspaceServices(env);
    const target = url ? { url } : path && config ? await services.privateMetadataStore.source(auth.workspaceId, path, config.bindingId) : null;
    if (!target) return invalid();
    const finalSource = { ...target, ...(userAgent !== undefined ? { userAgent } : {}) };
    if (kind === 'templates') {
      return jsonResponse(await convertTemplateSource(fetchSubscription, finalSource));
    }
    return jsonResponse(await convertSource(fetchSubscription, finalSource, tagPrefix ?? config?.tagPrefix));
  }

  const auth = await requirePrimaryWorkspaceAuth(request, env);
  if (auth instanceof Response) return auth;
  const { snapshot, workspaceId, revision } = auth;
  const services = createPrimaryWorkspaceServices(env);
  const vault = services.privateMetadataStore;

  if (route === '/api/assets/remote/refresh' && request.method === 'POST') {
    const parsed = refresh.safeParse(input);
    if (!parsed.success) return invalid();
    const download = 'kind' in parsed.data ? scheduledDownloader() : fetchSubscription;
    const result = await refreshRemote({ ...services, download }, workspaceId, now, parsed.data, undefined, auth);
    return jsonResponse({ revision: result.revision, summary: result.summary, ...(result.stats ? { stats: result.stats, subscriptionInfo: result.subscriptionInfo } : {}) });
  }
  if (route !== '/api/assets/remote' || !['PUT', 'DELETE'].includes(request.method)) return invalid();
  const removing = request.method === 'DELETE';
  const parsed = (removing ? detach : bind).safeParse(input);
  if (!parsed.success) return invalid();
  const data = parsed.data;
  const targetPath = parseManagedAssetPath(data.path);
  const from = data.oldPath ?? data.path;
  const fromPath = parseManagedAssetPath(from);
  if (!targetPath || !fromPath || targetPath.kind !== fromPath.kind) return invalid();
  if (data.expectedRevision !== revision) throw new WorkspaceConflictError(data.expectedRevision, revision);

  if (removing) {
    const existing = snapshot.assets[fromPath.kind][fromPath.entityId];
    const old = snapshot.metadata?.entities[from]?.editor?.remoteSubscription;
    const command = {
      workspaceId, expectedRevision: revision, revisionId: crypto.randomUUID(), createdAt: now, path: data.path,
      oldPath: data.oldPath, metadata: { note: data.note ?? existing?.note ?? '' },
    };
    if (!old || !existing) throw new AssetNotFoundError(from);
    let content: unknown = existing.content;
    if ('content' in data && data.content !== undefined) {
      try { content = parseStrictJson(data.content); } catch { return invalid(); }
      if (!content || typeof content !== 'object' || Array.isArray(content)) return invalid();
      if (fromPath.kind === 'nodes' && !nodeSetSchema.safeParse(content).success) return invalid();
      if (fromPath.kind === 'templates' && !isPureAssetContent(content as JsonAsset['content'])) return invalid();
    }
    const saved = await saveManagedAsset(services.workspaceStore, vault,
      { ...command, asset: { path: data.path, content: content as JsonAsset['content'] } }, null, auth);
    return jsonResponse({ success: true, revision: saved.revision, state: { profiles: saved.snapshot.profiles } });
  }

  const options = data as z.infer<typeof bind>;
  if (targetPath.kind === 'templates' && options.tagPrefix !== undefined) return invalid();
  if (options.url) publicTarget(options.url);
  if (!options.url && !snapshot.metadata?.entities[from]?.editor?.remoteSubscription) return invalid();
  return jsonResponse(await bindRemote({ ...services, download: fetchSubscription }, auth, options, now, publicTarget));
}
