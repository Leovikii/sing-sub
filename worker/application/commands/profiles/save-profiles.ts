import { stateDataSchema, type StateData, type WorkspaceSnapshot } from '../../../../shared';
import { canonicalJson } from '../../../domain/revisions/canonical-json';
import { executeWorkspaceCommand, type WorkspaceCommand } from '../execute-workspace-command';
import type { WorkspaceStore } from '../../ports/workspace-store';
import { profilePath, projectProfile, pureProfile } from '../../../lib/workspace-metadata';

export interface SaveProfilesCommand extends WorkspaceCommand {
  state: StateData; oldProfileName?: string; profileName?: string;
}
export async function saveProfiles(store: WorkspaceStore<WorkspaceSnapshot>, command: SaveProfilesCommand) {
  const state = stateDataSchema.parse(command.state);
  const result = await executeWorkspaceCommand(store, command, (snapshot, original) => {
    const { entities } = snapshot.metadata;
    const previous = new Map(snapshot.profiles.map(p => [p.name, p]));
    const renamedFrom = command.profileName && command.profileName !== command.oldProfileName &&
      state.profiles.some(p => p.name === command.profileName) ? command.oldProfileName : undefined;
    let dirty = previous.size !== state.profiles.length;
    const profiles = state.profiles.map(profile => {
      const oldName = command.profileName === profile.name && command.oldProfileName ? command.oldProfileName : profile.name;
      const old = profile.name === renamedFrom ? undefined : previous.get(oldName);
      const definition = pureProfile(profile);
      const changed = !old || (old.note ?? '') !== (profile.note ?? '') ||
        canonicalJson(pureProfile(old)) !== canonicalJson(definition);
      if (!changed && old.order === profile.order) return old;
      dirty = true;
      const meta = { ...(old && original.metadata.entities[profilePath(oldName)]), note: profile.note ?? '', order: profile.order,
        ...(!old ? { createdAt: command.createdAt } : {}),
        ...(changed ? { updatedAt: command.createdAt } : {}) };
      entities[profilePath(profile.name)] = meta;
      return projectProfile(definition, meta);
    });
    if (!dirty) return 'unchanged';
    for (const p of profiles) previous.delete(p.name);
    for (const name of previous.keys()) delete entities[profilePath(name)];
    snapshot.profiles = profiles;
  });
  return { revision: result.revision, previousRevision: result.previousRevision, state: { profiles: result.snapshot.profiles } };
}
