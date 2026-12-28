import { RemoteError } from '../application/ports/remote-subscription';
import { observed } from '../application/commands/subscription/refresh';
import { deleteAsset, saveManagedAsset, type SaveAssetCommand } from '../application/commands/assets/mutate-asset';
import { createPrimaryWorkspaceServices } from '../composition/primary-workspace-services';
import { parseStrictJson } from '../../shared/strict-json';
import { editorSelectionSchema, nodeSetSchema, putFileRequestSchema } from '../../shared';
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
    updatedAt: auth.snapshot.createdAt,
    nodes: summaries(auth.snapshot.assets.nodes, auth.snapshot.metadata, states),
    templates: summaries(auth.snapshot.assets.templates, auth.snapshot.metadata, states),
  };
  return jsonResponse(result);
}

export async function handleGetFile(request: Request, env: Env): Promise<Response> {
  const auth = await requirePrimaryWorkspaceAuth(request, env);
  if (auth instanceof Response) return auth;
  const { searchParams } = new URL(request.url);
  const path = searchParams.get('path');
  const target = path ? parseManagedAssetPath(path) : null;
  if (!path || !target) return errorResponse('Unsupported file path', 400, 'VALIDATION_FAILED');
  const assets = auth.snapshot.assets[target.kind];
  if (!Object.hasOwn(assets, target.entityId)) return errorResponse('Asset not found', 404, 'ASSET_NOT_FOUND');
  const asset = assets[target.entityId];
  const rawMetadata = auth.snapshot.metadata?.entities[path] ?? {};
  const metadata = rawMetadata.editor?.remoteSubscription
    ? { ...rawMetadata, editor: { ...rawMetadata.editor } }
    : rawMetadata;
  let remoteUrl: string | null | undefined;
  if (metadata.editor?.remoteSubscription) {
    const vault = createPrimaryWorkspaceServices(env).privateMetadataStore;
    const remote = metadata.editor.remoteSubscription;
    metadata.editor.remoteSubscription = observed(remote, await vault.observations(auth.workspaceId));
    if (searchParams.get('includeSource') === '1') {
      try {
        remoteUrl = (await vault.source(auth.workspaceId, path, remote.bindingId)).url;
      } catch (error) {
        if (!(error instanceof RemoteError && error.code === 'REMOTE_CREDENTIAL')) throw error;
        remoteUrl = null;
      }
    }
  }
  return jsonResponse({ remoteUrl, content: JSON.stringify(asset.content, null, 2), sha: auth.revision, metadata });
}

export async function handleEditorResources(request: Request, env: Env): Promise<Response> {
  const auth = await requirePrimaryWorkspaceAuth(request, env);
  if (auth instanceof Response) return auth;
  const parsed = editorSelectionSchema.safeParse(await request.json().catch(() => null));
  const invalid = () => errorResponse('Invalid resource selection', 400, 'VALIDATION_FAILED');
  if (!parsed.success) return invalid();
  const { template, nodes } = parsed.data;
  if (new Set(nodes).size !== nodes.length) return invalid();
  const selection = { nodes, templates: template ? [template] : [] };
  const result: { nodes: unknown[]; template: unknown; revision: string } = { nodes: [], template: null, revision: auth.revision };
  let bytes = 0;
  for (const kind of ['templates', 'nodes'] as const) {
    const assets = auth.snapshot.assets[kind];
    for (const path of selection[kind]) {
      const target = parseManagedAssetPath(path);
      if (target?.kind !== kind) return invalid();
      if (!Object.hasOwn(assets, target.entityId)) return errorResponse('Asset not found', 404, 'ASSET_NOT_FOUND');
      const { content } = assets[target.entityId];
      bytes += new TextEncoder().encode(JSON.stringify(content)).byteLength;
      if (bytes > 8 * 1024 * 1024) return errorResponse('Selection too large', 413, 'VALIDATION_FAILED');
      if (kind === 'templates') result.template = content;
      else result.nodes.push(content);
    }
  }
  return jsonResponse(result);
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

  if (new TextEncoder().encode(parsed.data.content).byteLength > 2 * 1024 * 1024) {
    return errorResponse('Asset too large', 413, 'VALIDATION_FAILED');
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
  const result = await saveManagedAsset(workspaceStore, privateMetadataStore, command);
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
