import { deleteAsset, saveAsset } from '../application/commands/assets/mutate-asset';
import { WorkspaceConflictError } from '../application/errors/workspace-conflict';
import { createPrimaryWorkspaceServices } from '../composition/primary-workspace-services';
import { parseStrictJson } from '../lib/strict-json';
import { splitAsset } from '../lib/workspace-metadata';
import { putFileRequestSchema, workspaceMetadataSchema, type EntityEditMetadata } from '../../shared';
import type { AssetSnapshot, JsonAsset, WorkspaceMetadata } from '../../shared';
import { parseManagedAssetPath } from '../domain/assets/managed-asset-path';
import { requirePrimaryWorkspaceAuth } from '../http/authenticate';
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
  const asset = auth.snapshot.assets[target.kind][target.entityId];
  if (!asset) return errorResponse('Asset not found', 404, 'ASSET_NOT_FOUND');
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
  const asset = auth.snapshot.assets.templates[target.entityId];
  if (!asset) return errorResponse('Template not found', 404, 'ASSET_NOT_FOUND');
  return jsonResponse({ content: asset.content, metadata: auth.snapshot.metadata?.entities[asset.path] ?? {} });
}

export async function handlePutFile(request: Request, env: Env): Promise<Response> {
  const auth = await requirePrimaryWorkspaceAuth(request, env);
  if (auth instanceof Response) return auth;
  const parsed = putFileRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errorResponse('Invalid asset request', 400, 'VALIDATION_FAILED');
  if (parsed.data.expectedRevision !== auth.revision) {
    throw new WorkspaceConflictError(parsed.data.expectedRevision, auth.revision);
  }
  const target = parseManagedAssetPath(parsed.data.path);
  const oldTarget = parsed.data.oldPath ? parseManagedAssetPath(parsed.data.oldPath) : target;
  if (!target || !oldTarget || target.kind !== oldTarget.kind) {
    return errorResponse('Unsupported asset path', 400, 'VALIDATION_FAILED');
  }

  const previous = auth.snapshot.assets[oldTarget.kind][oldTarget.entityId];
  const previousMetadata = auth.snapshot.metadata?.entities[previous?.path ?? ''];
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

  let metadata: EntityEditMetadata;
  try {
    const separated = splitAsset({ path: parsed.data.path, content: content as JsonAsset['content'] }, {
      ...previousMetadata,
      ...parsed.data.metadata,
    });
    workspaceMetadataSchema.parse({ schemaVersion: 1, entities: { [parsed.data.path]: separated.metadata } });
    content = separated.asset.content;
    metadata = { note: separated.metadata.note, editor: separated.metadata.editor };
  } catch {
    return errorResponse('Invalid or ambiguous asset metadata', 400, 'VALIDATION_FAILED');
  }
  const createdAt = new Date().toISOString();
  const baseCommand = {
    workspaceId: auth.workspaceId,
    expectedRevision: parsed.data.expectedRevision,
    revisionId: crypto.randomUUID(),
    createdAt,
    path: parsed.data.path,
    oldPath: parsed.data.oldPath,
    metadata,
    asset: {
      path: parsed.data.path,
      content: content as JsonAsset['content'],
    },
  };
  const result = await saveAsset(createPrimaryWorkspaceServices(env).workspaceStore, baseCommand);
  return jsonResponse({
    success: true,
    revision: result.revision,
  });
}

export async function handleDeleteFile(request: Request, env: Env): Promise<Response> {
  const auth = await requirePrimaryWorkspaceAuth(request, env);
  if (auth instanceof Response) return auth;
  const url = new URL(request.url);
  const path = url.searchParams.get('path');
  const expectedRevision = url.searchParams.get('expectedRevision');
  if (!path || !expectedRevision || !parseManagedAssetPath(path)) {
    return errorResponse('Invalid asset delete request', 400, 'VALIDATION_FAILED');
  }
  const result = await deleteAsset(createPrimaryWorkspaceServices(env).workspaceStore, {
    workspaceId: auth.workspaceId,
    expectedRevision,
    revisionId: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    path,
  });
  return jsonResponse({ success: true, revision: result.revision });
}
