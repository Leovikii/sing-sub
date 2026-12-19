import {
  workspaceSnapshotSchema,
  type WorkspaceSnapshot,
} from '../../../../shared';
import type { WorkspaceStore } from '../../ports/workspace-store';
import { projectWorkspace } from '../../../lib/workspace-metadata';

export interface InitializeEmptyWorkspaceCommand {
  workspaceId: string;
  revisionId: string;
  createdAt: string;
}

export function initializeEmptyWorkspace(
  store: WorkspaceStore<WorkspaceSnapshot>,
  command: InitializeEmptyWorkspaceCommand,
) {
  const snapshot = workspaceSnapshotSchema.parse({
    schemaVersion: 6,
    workspaceId: command.workspaceId,
    revisionId: command.revisionId,
    previousRevisionId: null,
    createdAt: command.createdAt,
    settings: {
      tokenVersion: 1,
    },
    profiles: [],
    assets: {
      nodes: {},
      templates: {},
    },
    metadata: { schemaVersion: 1, entities: {} },
  });
  return store.create({ workspaceId: command.workspaceId, snapshot: projectWorkspace(snapshot) });
}
