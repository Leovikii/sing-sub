import { observed } from '../application/commands/subscription/refresh';
import { deleteAsset, saveAsset, saveManagedAsset, type SaveAssetCommand } from '../application/commands/assets/mutate-asset';
import { createPrimaryWorkspaceServices } from '../composition/primary-workspace-services';
import { parseStrictJson } from '../lib/strict-json';
import { nodeSetSchema, putFileRequestSchema } from '../../shared';
import type { RemoteSubscription, AssetSnapshot, JsonAsset, WorkspaceMetadata } from '../../shared';
import { parseManagedAssetPath } from '../domain/assets/managed-asset-path';
import { requireAccess, requirePrimaryWorkspaceAuth } from '../http/authenticate';
import { PRIMARY_WORKSPACE_ID } from '../domain/workspace/primary-workspace';
import { errorResponse, jsonResponse } from '../lib/security';
import type { Env } from '../types';

function summaries(assets: Record<string, JsonAsset>, metadata?: WorkspaceMetadata, states: Record<string, RemoteSubscription> = {}) {
  return Object.values(assets)
    .map(asset => {
      const config = metadata?.entities[asset.path]?.editor?.remoteSubscription;
      return { ...(config ? { remoteSubscription: observed(config, states) } : {}), path: asset.path, order: metadata?.entities[asset.path]?.order, note: asset.note || '', ...(asset.updatedAt ? { updatedAt: asset.updatedAt } : {}) };
    })
    .sort((left, right) => (left.order ?? Number.MAX_SAFE_INTEGER) - (right.order ?? Number.MAX_SAFE_INTEGER) || (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
}

export async function handleGetAssets(request: Request, env: Env): Promise<Response> {
  const auth = await requirePrimaryWorkspaceAuth(request, env);
  if (auth instanceof Response) return auth;
  const states = await createPrimaryWorkspaceServices(env).privateMetadataStore.observations(auth.workspaceId);
  const result: AssetSnapshot = {
    nodes: summaries(auth.snapshot.assets.nodes, auth.snapshot.metadata, states),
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
  const metadata = auth.snapshot.metadata?.entities[path] ?? {};
  if (metadata.editor?.remoteSubscription) {
    const states = await createPrimaryWorkspaceServices(env).privateMetadataStore.observations(auth.workspaceId);
    metadata.editor.remoteSubscription = observed(metadata.editor.remoteSubscription, states);
  }
  return jsonResponse({ content: JSON.stringify(asset.content, null, 2), sha: auth.revision, metadata });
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
      Array.isArray(content) || (target.kind === 'nodes' && !nodeSetSchema.safeParse(content).success)) {
    return errorResponse('Asset JSON root is invalid', 400, 'VALIDATION_FAILED');
  }

  const { workspaceStore, privateMetadataStore } = createPrimaryWorkspaceServices(env);
  const command: SaveAssetCommand = {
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
  };
  const result = target.kind === 'nodes'
    ? await saveManagedAsset(workspaceStore, privateMetadataStore, command)
    : await saveAsset(workspaceStore, command);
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
  const { workspaceStore, privateMetadataStore } = createPrimaryWorkspaceServices(env);
  const result = await deleteAsset(workspaceStore, {
    workspaceId: PRIMARY_WORKSPACE_ID,
    expectedRevision,
    revisionId: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    path,
  }, privateMetadataStore);
  return jsonResponse({ success: true, revision: result.revision, state: { profiles: result.snapshot.profiles } });
}
