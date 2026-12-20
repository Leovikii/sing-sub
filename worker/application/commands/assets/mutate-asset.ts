import { editableMetadata, profilePath, updateAssetMetadata } from '../../../lib/workspace-metadata';
import type { RemoteStore, RemoteSource } from '../../ports/remote-subscription';
import { WorkspaceConflictError } from '../../errors/workspace-conflict';
import type { EntityEditMetadata, RemoteSubscription } from '../../../../shared';
import { jsonAssetSchema, type JsonAsset, type WorkspaceSnapshot } from '../../../../shared';
import { parseManagedAssetPath } from '../../../domain/assets/managed-asset-path';
import { executeWorkspaceCommand } from '../execute-workspace-command';
import { canonicalJson } from '../../../domain/revisions/canonical-json';
import { AssetAlreadyExistsError, AssetNotFoundError, InvalidAssetMetadataError } from '../../errors/asset-errors';
import type { WorkspaceRead, WorkspaceStore } from '../../ports/workspace-store';

interface AssetMutationBase {
  workspaceId: string;
  expectedRevision: string;
  revisionId: string;
  createdAt: string;
}

export interface SaveAssetCommand extends AssetMutationBase {
  path: string;
  oldPath?: string;
  asset: JsonAsset;
  metadata?: EntityEditMetadata;
  createOnly?: boolean;
}

export interface DeleteAssetCommand extends AssetMutationBase {
  path: string;
}

function updateProfileReferences(snapshot: WorkspaceSnapshot, kind: 'nodes' | 'templates', from: string, to: string, now: string) {
  for (const profile of snapshot.profiles) {
    if (kind === 'nodes') {
      if (!profile.nodesPaths.includes(from)) continue;
      profile.nodesPaths = [...new Set(profile.nodesPaths.map(path => path === from ? to : path).filter(Boolean))];
    } else {
      if (profile.templateUrl !== from) continue;
      profile.templateUrl = to;
    }
    profile.updated_at = Date.parse(now);
    const metadata = snapshot.metadata?.entities[profilePath(profile.name)];
    if (metadata) metadata.updatedAt = now;
  }
}

export async function saveManagedAsset(store: WorkspaceStore<WorkspaceSnapshot>, vault: RemoteStore, command: SaveAssetCommand,
  change?: { config: RemoteSubscription; source?: RemoteSource } | null, loaded?: WorkspaceRead<WorkspaceSnapshot>) {
  const from = command.oldPath ?? command.path;
  const current = loaded ?? await store.read(command.workspaceId);
  if (current.revision !== command.expectedRevision) throw new WorkspaceConflictError(command.expectedRevision, current.revision);
  const metadata = current.snapshot.metadata?.entities[from];
  const old = metadata?.editor?.remoteSubscription;
  if (old && change === undefined) {
    const existing = Object.values(current.snapshot.assets.nodes).find(asset => asset.path === from);
    const outbounds = (value: unknown) => value && typeof value === 'object' && 'outbounds' in value ? value.outbounds : [];
    if (canonicalJson(outbounds(existing?.content)) !== canonicalJson(outbounds(command.asset.content))) {
      throw new InvalidAssetMetadataError('Detach the subscription before editing generated outbounds');
    }
  }
  let config = change === undefined ? old : change?.config;
  let source = change?.source;
  if (old && config && from !== command.path && !source) {
    source = await vault.source(command.workspaceId, from, old.bindingId);
  }
  if (source && config) {
    config = { ...config, bindingId: crypto.randomUUID() };
    await vault.stage(command.workspaceId, command.path, config.bindingId, source);
  }
  const editor = { ...(change !== undefined || !command.metadata ? metadata?.editor : command.metadata.editor) };
  if (config) editor.remoteSubscription = config;
  else delete editor.remoteSubscription;
  const edit = { ...command.metadata, editor: Object.keys(editor).length ? editor : undefined };
  let result;
  try {
    result = await saveAsset(store, { ...command, metadata: edit }, current);
  } catch (error) {
    if (source && config) {
      // If the response was lost after head CAS, keep the live credential.
      const latest = await store.read(command.workspaceId);
      const active = latest.snapshot.metadata?.entities[command.path]?.editor?.remoteSubscription;
      if (active?.bindingId !== config.bindingId) await vault.discard(command.workspaceId, command.path, config.bindingId);
    }
    throw error;
  }
  if (old && old.bindingId !== config?.bindingId) await vault.discard(command.workspaceId, from, old.bindingId);
  return result;
}

export function saveAsset(store: WorkspaceStore<WorkspaceSnapshot>, command: SaveAssetCommand, current?: WorkspaceRead<WorkspaceSnapshot>) {
  const target = parseManagedAssetPath(command.path);
  const source = command.oldPath ? parseManagedAssetPath(command.oldPath) : target;
  if (!target || !source || target.kind !== source.kind) throw new Error('Invalid asset path');
  const asset = jsonAssetSchema.parse({ ...command.asset, path: command.path });
  return executeWorkspaceCommand(store, {
    current,
    unchanged: (before, after) => {
      const previous = before.metadata.entities[command.path];
      return !!previous && source.entityId === target.entityId &&
        canonicalJson(editableMetadata(previous)) === canonicalJson(editableMetadata(after.metadata.entities[command.path])) &&
        canonicalJson(before.assets[target.kind][target.entityId].content) === canonicalJson(asset.content);
    },
    workspaceId: command.workspaceId,
    expectedRevision: command.expectedRevision,
    update: snapshot => {
      const collection = snapshot.assets[target.kind];
      const oldPath = command.oldPath ?? command.path;
      const isRename = oldPath !== command.path;
      if (isRename && !Object.hasOwn(collection, source.entityId)) throw new AssetNotFoundError(oldPath);
      const targetKey = target.entityId.toLowerCase();
      const conflicts = Object.keys(collection).some(id => id.toLowerCase() === targetKey &&
        (isRename ? id !== source.entityId : command.createOnly || id !== target.entityId));
      if (conflicts) throw new AssetAlreadyExistsError(command.path);
      const previous = Object.hasOwn(collection, source.entityId) ? collection[source.entityId] : undefined;
      const prepared = updateAssetMetadata(snapshot, asset, previous, command.metadata, command.createdAt);
      if (isRename) {
        delete collection[source.entityId];
        updateProfileReferences(snapshot, target.kind, oldPath, command.path, command.createdAt);
      }
      collection[target.entityId] = prepared;
      return {
        ...snapshot,
        revisionId: command.revisionId,
        previousRevisionId: command.expectedRevision,
        createdAt: command.createdAt,
      };
    },
  });
}

export async function deleteAsset(store: WorkspaceStore<WorkspaceSnapshot>, command: DeleteAssetCommand, vault?: RemoteStore) {
  let bindingId: string | undefined;
  const target = parseManagedAssetPath(command.path);
  if (!target) throw new Error('Invalid asset path');
  const result = await executeWorkspaceCommand(store, {
    workspaceId: command.workspaceId,
    expectedRevision: command.expectedRevision,
    update: snapshot => {
      if (!Object.hasOwn(snapshot.assets[target.kind], target.entityId)) throw new AssetNotFoundError(command.path);
      bindingId = snapshot.metadata?.entities[command.path]?.editor?.remoteSubscription?.bindingId;
      delete snapshot.assets[target.kind][target.entityId];
      delete snapshot.metadata!.entities[command.path];
      updateProfileReferences(snapshot, target.kind, command.path, '', command.createdAt);
      return {
        ...snapshot,
        revisionId: command.revisionId,
        previousRevisionId: command.expectedRevision,
        createdAt: command.createdAt,
      };
    },
  });
  if (bindingId && vault) await vault.discard(command.workspaceId, command.path, bindingId);
  return result;
}
