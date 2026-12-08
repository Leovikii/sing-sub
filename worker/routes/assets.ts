import { deleteAsset, saveAsset } from '../application/commands/assets/mutate-asset';
import { createPrimaryWorkspaceServices } from '../composition/primary-workspace-services';
import { parseStrictJson } from '../lib/strict-json';
import { putFileRequestSchema } from '../../shared';
import type { AssetSnapshot, JsonAsset, WorkspaceMetadata } from '../../shared';
import { parseManagedAssetPath } from '../domain/assets/managed-asset-path';
import { requireAccess, requirePrimaryWorkspaceAuth } from '../http/authenticate';
import { PRIMARY_WORKSPACE_ID } from '../domain/workspace/primary-workspace';
import { errorResponse, jsonResponse } from '../lib/security';
import type { Env } from '../types';

function summaries(assets: Record<string, JsonAsset>, metadata?: WorkspaceMetadata) {
  return Object.values(assets)
    .map(asset => ({ path: asset.path, order: metadata?.entities[asset.path]?.order, note: asset.note || '', ...(asset.updatedAt ? { updatedAt: asset.updatedAt } : {}) }))
    .sort((left, right) => (left.order ?? Number.MAX_SAFE_INTEGER) - (right.order ?? Number.MAX_SAFE_INTEGER) || (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
}

export async function handleGetAssets(request: Request, env: Env): Promise<Response> {
  const auth = await requirePrimaryWorkspaceAuth(request, env);
  if (auth instanceof Response) return auth;
  const result: AssetSnapshot = {
    nodes: summaries(auth.snapshot.assets.nodes, auth.snapshot.metadata),
    templates: summaries(auth.snapshot.assets.templates, auth.snapshot.metadata),
  };
  return jsonResponse(result);
}

export async function handleGetFile(request: Request, env: Env): Promise<Response> {
  const auth = await requirePrimaryWorkspaceAuth(request, env);
  if (auth instanceof Response) return auth;
  const path = new URL(request.url).searchParams.get('path');
  const target = path ? parseManagedAssetPath(path) : null;
  if (!path || !target) return errorResponse('Unsupported file path', 400, 'VALIDATION_FAILED');
  const assets = auth.snapshot.assets[target.kind];
  if (!Object.hasOwn(assets, target.entityId)) return errorResponse('Asset not found', 404, 'ASSET_NOT_FOUND');
  const asset = assets[target.entityId];
  return jsonResponse({ content: JSON.stringify(asset.content, null, 2), sha: auth.revision, metadata: auth.snapshot.metadata?.entities[path] ?? {} });
}

export async function handleGetTemplate(request: Request, env: Env): Promise<Response> {
  const auth = await requirePrimaryWorkspaceAuth(request, env);
  if (auth instanceof Response) return auth;
  const source = new URL(request.url).searchParams.get('source');
  if (!source) return errorResponse('Missing template source', 400, 'VALIDATION_FAILED');
  if (/^https?:\/\//i.test(source)) return errorResponse('External templates are not supported', 400, 'VALIDATION_FAILED');
  const target = parseManagedAssetPath(source);
  if (!target || target.kind !== 'templates') {
    return errorResponse('Unsupported template source', 400, 'VALIDATION_FAILED');
  }
  if (!Object.hasOwn(auth.snapshot.assets.templates, target.entityId)) return errorResponse('Template not found', 404, 'ASSET_NOT_FOUND');
  const asset = auth.snapshot.assets.templates[target.entityId];
  return jsonResponse({ content: asset.content, metadata: auth.snapshot.metadata?.entities[asset.path] ?? {} });
}

export async function handlePutFile(request: Request, env: Env): Promise<Response> {
  const denied = await requireAccess(request, env);
  if (denied) return denied;
  const parsed = putFileRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errorResponse('Invalid asset request', 400, 'VALIDATION_FAILED');
  const target = parseManagedAssetPath(parsed.data.path);
  const oldTarget = parsed.data.oldPath ? parseManagedAssetPath(parsed.data.oldPath) : target;
  if (!target || !oldTarget || target.kind !== oldTarget.kind) {
    return errorResponse('Unsupported asset path', 400, 'VALIDATION_FAILED');
  }

  let content: unknown;
  try {
    content = parseStrictJson(parsed.data.content);
  } catch {
    return errorResponse('Asset is not valid JSON', 400, 'VALIDATION_FAILED');
  }
  if (!content || typeof content !== 'object' ||
      (target.kind === 'templates' && Array.isArray(content))) {
    return errorResponse('Asset JSON root is invalid', 400, 'VALIDATION_FAILED');
  }

  const result = await saveAsset(createPrimaryWorkspaceServices(env).workspaceStore, {
    workspaceId: PRIMARY_WORKSPACE_ID,
    expectedRevision: parsed.data.expectedRevision,
    revisionId: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    path: parsed.data.path,
    oldPath: parsed.data.oldPath,
    createOnly: parsed.data.sha === null,
    metadata: parsed.data.metadata && { note: parsed.data.metadata.note, editor: parsed.data.metadata.editor },
    asset: {
      path: parsed.data.path,
      content: content as JsonAsset['content'],
    },
  });
  return jsonResponse({
    success: true,
    revision: result.revision,
    state: { profiles: result.snapshot.profiles },
  });
}

export async function handleDeleteFile(request: Request, env: Env): Promise<Response> {
  const denied = await requireAccess(request, env);
  if (denied) return denied;
  const url = new URL(request.url);
  const path = url.searchParams.get('path');
  const expectedRevision = url.searchParams.get('expectedRevision');
  if (!path || !expectedRevision || !parseManagedAssetPath(path)) {
    return errorResponse('Invalid asset delete request', 400, 'VALIDATION_FAILED');
  }
  const result = await deleteAsset(createPrimaryWorkspaceServices(env).workspaceStore, {
    workspaceId: PRIMARY_WORKSPACE_ID,
    expectedRevision,
    revisionId: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    path,
  });
  return jsonResponse({ success: true, revision: result.revision, state: { profiles: result.snapshot.profiles } });
}
