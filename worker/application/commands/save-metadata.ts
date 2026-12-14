import type { MetadataCommand, WorkspaceSnapshot } from '../../../shared';
import { executeWorkspaceCommand } from './execute-workspace-command';
import type { WorkspaceStore } from '../ports/workspace-store';
import { markSyncLocalChange } from '../../domain/sync/sync-state';
import { profilePath } from '../../lib/workspace-metadata';

export function saveMetadata(store: WorkspaceStore<WorkspaceSnapshot>, command: MetadataCommand & {
  workspaceId: string; revisionId: string; createdAt: string;
}) {
  return executeWorkspaceCommand(store, {
    workspaceId: command.workspaceId, expectedRevision: command.expectedRevision,
    update: snapshot => {
      const entities = snapshot.metadata!.entities;
      const paths = Object.keys(entities).filter(path => path.startsWith(`sing-sub/${command.kind}/`));
      if (new Set(command.paths).size !== command.paths.length || paths.length !== command.paths.length || command.paths.some(path => !paths.includes(path))) throw new RangeError('Order must contain every entity of one kind exactly once');
      command.paths.forEach((path, index) => { entities[path].order = index; });
      if (command.kind === 'configs') snapshot.profiles.forEach(profile => { profile.order = entities[profilePath(profile.name)].order!; });
      return { ...snapshot, revisionId: command.revisionId, previousRevisionId: command.expectedRevision,
        createdAt: command.createdAt, sync: markSyncLocalChange(snapshot.sync, command.createdAt) };
    },
  });
}
