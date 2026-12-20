import type { MetadataCommand, WorkspaceSnapshot } from '../../../shared';
import { executeWorkspaceCommand, type WorkspaceCommand } from './execute-workspace-command';
import type { WorkspaceStore } from '../ports/workspace-store';
import { profilePath } from '../../lib/workspace-metadata';

export function saveMetadata(store: WorkspaceStore<WorkspaceSnapshot>, command: MetadataCommand & WorkspaceCommand) {
  return executeWorkspaceCommand(store, command, snapshot => {
    const { entities } = snapshot.metadata;
    const prefix = 'sing-sub/' + command.kind + '/';
    const remaining = new Set(Object.keys(entities).filter(path => path.startsWith(prefix)));
    if (remaining.size !== command.paths.length || !command.paths.every(path => remaining.delete(path))) {
      throw new RangeError('Order must contain every entity of one kind exactly once');
    }
    if (command.paths.every((path, index) => entities[path].order === index)) return 'unchanged';
    command.paths.forEach((path, order) => { entities[path] = { ...entities[path], order }; });
    if (command.kind === 'configs') {
      snapshot.profiles = snapshot.profiles.map(p => ({ ...p, order: entities[profilePath(p.name)].order! }));
    }
  });
}
