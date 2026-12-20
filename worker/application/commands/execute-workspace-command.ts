import type { WorkspaceRevision } from '../../../shared';
import { WorkspaceConflictError } from '../errors/workspace-conflict';
import type { PublishWorkspaceResult, WorkspaceRead, WorkspaceStore } from '../ports/workspace-store';

export interface ExecuteWorkspaceCommand<TSnapshot> {
  workspaceId: string;
  expectedRevision: WorkspaceRevision;
  current?: WorkspaceRead<TSnapshot>;
  update(snapshot: TSnapshot): TSnapshot;
  unchanged?(before: TSnapshot, after: TSnapshot): boolean;
}

export async function executeWorkspaceCommand<TSnapshot>(
  store: WorkspaceStore<TSnapshot>,
  command: ExecuteWorkspaceCommand<TSnapshot>,
): Promise<PublishWorkspaceResult & { snapshot: TSnapshot }> {
  const current = command.current ?? await store.read(command.workspaceId);
  if (current.workspaceId !== command.workspaceId) throw new Error('Workspace mismatch');
  if (current.revision !== command.expectedRevision) {
    throw new WorkspaceConflictError(command.expectedRevision, current.revision);
  }

  const next = command.update(structuredClone(current.snapshot));
  const result = await store.publish({
    workspaceId: command.workspaceId,
    expectedRevision: command.expectedRevision,
    expectedHeadEtag: current.headEtag,
    preserveUndo: command.unchanged?.(current.snapshot, next) ? current.undo ?? null : undefined,
    snapshot: next,
  });
  return { ...result, snapshot: next };
}
