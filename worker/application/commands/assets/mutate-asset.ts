import { profilePath, updateAssetMetadata } from '../../../lib/workspace-metadata';
import type { RemoteStore, RemoteSource } from '../../ports/remote-subscription';
import { WorkspaceConflictError } from '../../errors/workspace-conflict';
import type { EntityEditMetadata, RemoteSubscription } from '../../../../shared';
import { jsonAssetSchema, type JsonAsset, type WorkspaceSnapshot } from '../../../../shared';
import { parseManagedAssetPath } from '../../../domain/assets/managed-asset-path';
import { executeWorkspaceCommand, type WorkspaceCommand } from '../execute-workspace-command';
import { canonicalJson } from '../../../domain/revisions/canonical-json';
import { AssetAlreadyExistsError, AssetNotFoundError, InvalidAssetMetadataError } from '../../errors/asset-errors';
import type { WorkspaceRead, WorkspaceStore } from '../../ports/workspace-store';

export interface SaveAssetCommand extends WorkspaceCommand {
  path: string;
  oldPath?: string;
  asset: JsonAsset;
  metadata?: EntityEditMetadata;
  createOnly?: boolean;
}

export interface DeleteAssetCommand extends WorkspaceCommand {
  path: string;
}

function updateProfileReferences(snapshot: WorkspaceSnapshot, kind: 'nodes' | 'templates', from: string, to: string, now: string) {
  snapshot.profiles = snapshot.profiles.map(profile => {
    if (kind === 'nodes') {
      if (!profile.nodesPaths.includes(from)) return profile;
      profile = { ...profile, nodesPaths: [...new Set(profile.nodesPaths.map(path => path === from ? to : path).filter(Boolean))] };
    } else {
      if (profile.templateUrl !== from) return profile;
      profile = { ...profile, templateUrl: to };
    }
    profile.updated_at = Date.parse(now);
    const path = profilePath(profile.name);
    snapshot.metadata.entities[path] = { ...snapshot.metadata.entities[path], updatedAt: now };
    return profile;
  });
}

export async function saveManagedAsset(store: WorkspaceStore<WorkspaceSnapshot>, vault: RemoteStore, command: SaveAssetCommand,
  change?: { config: RemoteSubscription; source?: RemoteSource } | null, loaded?: WorkspaceRead<WorkspaceSnapshot>) {
  const from = command.oldPath ?? command.path;
  const fromTarget = parseManagedAssetPath(from);
  if (!fromTarget) throw new Error('Invalid asset path');
  const current = loaded ?? await store.read(command.workspaceId);
  if (current.revision !== command.expectedRevision) throw new WorkspaceConflictError(command.expectedRevision, current.revision);
  const metadata = current.snapshot.metadata?.entities[from];
  const old = metadata?.editor?.remoteSubscription;
  if (old && change === undefined) {
    const existing = current.snapshot.assets[fromTarget.kind][fromTarget.entityId];
    if (fromTarget.kind === 'nodes') {
      const outbounds = (value: unknown) => value && typeof value === 'object' && 'outbounds' in value ? value.outbounds : [];
      if (canonicalJson(outbounds(existing?.content)) !== canonicalJson(outbounds(command.asset.content))) {
        throw new InvalidAssetMetadataError('Detach the subscription before editing generated outbounds');
      }
    } else if (canonicalJson(existing?.content) !== canonicalJson(command.asset.content)) {
      throw new InvalidAssetMetadataError('Detach the remote template before editing content');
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
      try {
        const latest = await store.read(command.workspaceId);
        const active = latest.snapshot.metadata?.entities[command.path]?.editor?.remoteSubscription;
        if (active?.bindingId !== config.bindingId) await vault.discard(command.workspaceId, command.path, config.bindingId);
      } catch {
        // Keep the original write error; deferred cleanup handles stale credentials.
      }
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
  return executeWorkspaceCommand(store, command, snapshot => {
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
    if (!prepared) return 'unchanged';
    const updated = { ...collection, [target.entityId]: prepared.asset };
    if (isRename) {
      delete updated[source.entityId];
      updateProfileReferences(snapshot, target.kind, oldPath, command.path, command.createdAt);
    }
    snapshot.assets = { ...snapshot.assets, [target.kind]: updated };
    if (prepared.layoutOnly) return 'layout';
  }, current);
}

export async function deleteAsset(store: WorkspaceStore<WorkspaceSnapshot>, command: DeleteAssetCommand, vault?: RemoteStore) {
  let bindingId: string | undefined;
  const target = parseManagedAssetPath(command.path);
  if (!target) throw new Error('Invalid asset path');
  const result = await executeWorkspaceCommand(store, command, snapshot => {
    if (!Object.hasOwn(snapshot.assets[target.kind], target.entityId)) throw new AssetNotFoundError(command.path);
    bindingId = snapshot.metadata?.entities[command.path]?.editor?.remoteSubscription?.bindingId;
    const updated = { ...snapshot.assets[target.kind] };
    delete updated[target.entityId];
    snapshot.assets = { ...snapshot.assets, [target.kind]: updated };
    delete snapshot.metadata!.entities[command.path];
    updateProfileReferences(snapshot, target.kind, command.path, '', command.createdAt);
  });
  if (bindingId && vault) await vault.discard(command.workspaceId, command.path, bindingId);
  return result;
}
