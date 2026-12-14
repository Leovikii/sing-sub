import { z } from 'zod';
import { bindRemote } from '../application/commands/subscription/bind';
import { nodeSetSchema, remoteSubscriptionSchema, type JsonAsset } from '../../shared';
import { saveManagedAsset } from '../application/commands/assets/mutate-asset';
import { convertSource, refreshRemote } from '../application/commands/subscription/refresh';
import { RemoteError } from '../application/ports/remote-subscription';
import { WorkspaceConflictError } from '../application/errors/workspace-conflict';
import { AssetNotFoundError } from '../application/errors/asset-errors';
import { createPrimaryWorkspaceServices } from '../composition/primary-workspace-services';
import { requirePrimaryWorkspaceAuth } from '../http/authenticate';
import { fetchSubscription, publicTarget } from '../infrastructure/subscription/fetch';
import { errorResponse, jsonResponse } from '../lib/security';
import { parseStrictJson } from '../lib/strict-json';
import type { Env } from '../types';

const path = z.string().regex(/^sing-sub\/nodes\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.json$/);
const write = z.strictObject({ path, expectedRevision: z.string().min(1) });
const source = {
  url: z.string().min(1).max(8192).optional(),
  userAgent: z.string().regex(/^[\x20-\x7e]{0,256}$/).optional(),
  tagPrefix: remoteSubscriptionSchema.shape.tagPrefix,
};
const preview = z.strictObject({ ...source, path: path.optional(), rawText: z.string().max(2097152).optional() });
const edit = write.extend({ oldPath: path.optional(), note: z.string().optional() });
const bind = edit.extend({ ...source, enabled: z.boolean().optional(), intervalHours: remoteSubscriptionSchema.shape.intervalHours.optional(),
  createOnly: z.boolean().optional() });
const detach = edit.extend({ content: z.string().optional() });
const invalid = () => errorResponse('Invalid remote node request', 400, 'VALIDATION_FAILED');

export async function handleRemoteNodes(request: Request, env: Env) {
  const auth = await requirePrimaryWorkspaceAuth(request, env);
  if (auth instanceof Response) return auth;
  const { snapshot, workspaceId, revision } = auth;
  const services = createPrimaryWorkspaceServices(env);
  const vault = services.privateMetadataStore;
  const route = new URL(request.url).pathname;
  const input = await request.json().catch(() => null);
  const now = new Date().toISOString();
  try {
    if (route === '/api/nodes/remote/preview' && request.method === 'POST') {
      const parsed = preview.safeParse(input);
      if (!parsed.success) return invalid();
      const { rawText, path, url, userAgent, tagPrefix } = parsed.data;
      const config = path ? snapshot.metadata?.entities[path]?.editor?.remoteSubscription : undefined;
      if (rawText !== undefined) {
        if (url || new TextEncoder().encode(rawText).length > 2097152) return invalid();
        return jsonResponse(await convertSource(fetchSubscription, { rawText }, tagPrefix));
      }
      const target = url ? { url } : path && config ? await vault.source(workspaceId, path, config.bindingId) : null;
      if (!target) return invalid();
      return jsonResponse(await convertSource(fetchSubscription, { ...target, ...(userAgent !== undefined ? { userAgent } : {}) },
        tagPrefix ?? config?.tagPrefix));
    }
    if (route === '/api/nodes/remote/refresh' && request.method === 'POST') {
      const parsed = write.safeParse(input);
      if (!parsed.success) return invalid();
      return jsonResponse(await refreshRemote({ ...services, download: fetchSubscription }, workspaceId, now, parsed.data));
    }
    if (route !== '/api/nodes/remote' || !['PUT', 'DELETE'].includes(request.method)) return invalid();
    const removing = request.method === 'DELETE';
    const parsed = (removing ? detach : bind).safeParse(input);
    if (!parsed.success) return invalid();
    const data = parsed.data;
    if (data.expectedRevision !== revision) throw new WorkspaceConflictError(data.expectedRevision, revision);
    if (removing) {
      const from = data.oldPath ?? data.path;
      const existing = Object.values(snapshot.assets.nodes).find(asset => asset.path === from);
      const old = snapshot.metadata?.entities[from]?.editor?.remoteSubscription;
      const command = {
        workspaceId, expectedRevision: revision, revisionId: crypto.randomUUID(), createdAt: now, path: data.path,
        oldPath: data.oldPath, metadata: { note: data.note ?? existing?.note ?? '' },
      };
      if (!old || !existing) throw new AssetNotFoundError(from);
      let content: unknown = existing.content;
      if ('content' in data && data.content !== undefined) {
        try { content = parseStrictJson(data.content); } catch { return invalid(); }
        if (!nodeSetSchema.safeParse(content).success) return invalid();
      }
      const saved = await saveManagedAsset(services.workspaceStore, vault,
        { ...command, asset: { path: data.path, content: content as JsonAsset['content'] } }, null);
      return jsonResponse({ success: true, revision: saved.revision, state: { profiles: saved.snapshot.profiles } });
    }

    const options = data as z.infer<typeof bind>;
    if (options.url) publicTarget(options.url);
    if (!options.url && !snapshot.metadata?.entities[options.oldPath ?? options.path]?.editor?.remoteSubscription) return invalid();
    return jsonResponse(await bindRemote({ ...services, download: fetchSubscription }, snapshot, options, now));
  } catch (error) {
    if (error instanceof RemoteError) return errorResponse('Remote subscription failed', error.code === 'REMOTE_URL' ? 400 : 422, error.code);
    throw error;
  }
}
