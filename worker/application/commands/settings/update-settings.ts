import type { WorkspaceSnapshot } from '../../../../shared';
import { WorkspaceConflictError } from '../../errors/workspace-conflict';
import type { WorkspaceStore } from '../../ports/workspace-store';

export interface UpdateWorkspaceSettingsCommand {
  workspaceId: string;
  expectedRevision: string;
  revisionId: string;
  createdAt: string;
  rotateSubscriptionToken: boolean;
}

export async function updateWorkspaceSettings(
  store: WorkspaceStore<WorkspaceSnapshot>,
  command: UpdateWorkspaceSettingsCommand,
) {
  const current = await store.read(command.workspaceId);
  if (current.revision !== command.expectedRevision) {
    throw new WorkspaceConflictError(command.expectedRevision, current.revision);
  }
  if (!command.rotateSubscriptionToken) return current;
  const snapshot = {
    ...current.snapshot,
    revisionId: command.revisionId,
    previousRevisionId: current.revision,
    createdAt: command.createdAt,
    settings: { ...current.snapshot.settings, tokenVersion: current.snapshot.settings.tokenVersion + 1 },
  };
  const { revision } = await store.publish({
    workspaceId: command.workspaceId,
    expectedRevision: current.revision,
    expectedHeadEtag: current.headEtag,
    snapshot,
  });
  return { workspaceId: command.workspaceId, revision, snapshot };
}
