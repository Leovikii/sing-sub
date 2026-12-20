import type { WorkspaceSnapshot } from '../../../shared';
import { WorkspaceConflictError } from '../errors/workspace-conflict';
import type { WorkspaceRead, WorkspaceStore } from '../ports/workspace-store';

export interface WorkspaceCommand {
  workspaceId: string;
  expectedRevision: string;
  revisionId: string;
  createdAt: string;
}

export async function executeWorkspaceCommand(
  store: WorkspaceStore<WorkspaceSnapshot>,
  command: WorkspaceCommand,
  update: (draft: WorkspaceSnapshot, original: WorkspaceSnapshot) => 'unchanged' | 'layout' | void,
  current?: WorkspaceRead<WorkspaceSnapshot>,
) {
  current ??= await store.read(command.workspaceId);
  const { workspaceId, revision, snapshot } = current;
  if (workspaceId !== command.workspaceId) throw new Error('Workspace mismatch');
  if (revision !== command.expectedRevision) throw new WorkspaceConflictError(command.expectedRevision, revision);

  // Commands replace edited entries. Never clone or mutate unrelated asset bodies.
  const next = { ...snapshot, revisionId: command.revisionId, previousRevisionId: revision, createdAt: command.createdAt,
    metadata: { ...snapshot.metadata, entities: { ...snapshot.metadata.entities } } };
  const change = update(next, snapshot);
  if (change === 'unchanged') return { revision, previousRevision: snapshot.previousRevisionId, snapshot };

  const result = await store.publish({
    workspaceId, expectedRevision: revision, expectedHeadEtag: current.headEtag,
    preserveUndo: change === 'layout' ? current.undo ?? null : undefined,
    snapshot: next,
  });
  return { ...result, snapshot: next };
}
