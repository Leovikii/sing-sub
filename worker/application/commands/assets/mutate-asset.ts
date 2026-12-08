import { normalizeWorkspace, profilePath, updateAssetMetadata } from '../../../lib/workspace-metadata';
import type { EntityEditMetadata } from '../../../../shared';
import { jsonAssetSchema, type JsonAsset, type WorkspaceSnapshot } from '../../../../shared';
import { parseManagedAssetPath } from '../../../domain/assets/managed-asset-path';
import { executeWorkspaceCommand } from '../execute-workspace-command';
import { AssetAlreadyExistsError, AssetNotFoundError } from '../../errors/asset-errors';
import type { WorkspaceStore } from '../../ports/workspace-store';
import { markSyncLocalChange } from '../../../domain/sync/sync-state';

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
  const field = kind === 'nodes' ? 'nodesPath' : 'templateUrl';
  for (const profile of snapshot.profiles) {
    if (profile[field] !== from) continue;
    profile[field] = to;
    profile.updated_at = Date.parse(now);
    const metadata = snapshot.metadata?.entities[profilePath(profile.name)];
    if (metadata) metadata.updatedAt = now;
  }
}

export function saveAsset(store: WorkspaceStore<WorkspaceSnapshot>, command: SaveAssetCommand) {
  const target = parseManagedAssetPath(command.path);
  const source = command.oldPath ? parseManagedAssetPath(command.oldPath) : target;
  if (!target || !source || target.kind !== source.kind) throw new Error('Invalid asset path');
  const asset = jsonAssetSchema.parse({ ...command.asset, path: command.path });
  return executeWorkspaceCommand(store, {
    workspaceId: command.workspaceId,
    expectedRevision: command.expectedRevision,
    update: sourceSnapshot => {
      const snapshot = normalizeWorkspace(sourceSnapshot);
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
        sync: markSyncLocalChange(snapshot.sync, command.createdAt),
      };
    },
  });
}

export function deleteAsset(store: WorkspaceStore<WorkspaceSnapshot>, command: DeleteAssetCommand) {
  const target = parseManagedAssetPath(command.path);
  if (!target) throw new Error('Invalid asset path');
  return executeWorkspaceCommand(store, {
    workspaceId: command.workspaceId,
    expectedRevision: command.expectedRevision,
    update: sourceSnapshot => {
      const snapshot = normalizeWorkspace(sourceSnapshot);
      if (!Object.hasOwn(snapshot.assets[target.kind], target.entityId)) throw new AssetNotFoundError(command.path);
      delete snapshot.assets[target.kind][target.entityId];
      delete snapshot.metadata!.entities[command.path];
      updateProfileReferences(snapshot, target.kind, command.path, '', command.createdAt);
      return {
        ...snapshot,
        revisionId: command.revisionId,
        previousRevisionId: command.expectedRevision,
        createdAt: command.createdAt,
        sync: markSyncLocalChange(snapshot.sync, command.createdAt),
      };
    },
  });
}
