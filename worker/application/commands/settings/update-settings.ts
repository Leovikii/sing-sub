import type { WorkspaceSnapshot } from '../../../../shared';
import { WorkspaceConflictError } from '../../errors/workspace-conflict';
import type { WorkspaceStore } from '../../ports/workspace-store';

export interface ResetSubscriptionTokenCommand {
  workspaceId: string;
  expectedRevision: string;
  revisionId: string;
  createdAt: string;
}

export async function resetSubscriptionToken(
  store: WorkspaceStore<WorkspaceSnapshot>,
  command: ResetSubscriptionTokenCommand,
) {
  const current = await store.read(command.workspaceId);
  if (current.revision !== command.expectedRevision) {
    throw new WorkspaceConflictError(command.expectedRevision, current.revision);
  }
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
    preserveUndo: current.undo ?? null,
    snapshot,
  });
  return { workspaceId: command.workspaceId, revision, snapshot };
}
