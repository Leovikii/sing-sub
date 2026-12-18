import { resetSubscriptionTokenRequestSchema, type WorkspaceSettingsResult } from '../../shared';
import { toPublicWorkspaceSettings } from '../application/auth/public-workspace-settings';
import { initializeEmptyWorkspace } from '../application/commands/workspace/initialize-empty-workspace';
import { resetSubscriptionToken } from '../application/commands/settings/update-settings';
import { createPrimaryWorkspaceServices } from '../composition/primary-workspace-services';
import { PRIMARY_WORKSPACE_ID } from '../domain/workspace/primary-workspace';
import { WorkspaceAlreadyExistsError, WorkspaceNotFoundError } from '../infrastructure/r2/r2-workspace-errors';
import { requireAccess } from '../http/authenticate';
import { errorResponse, jsonResponse } from '../lib/security';
import type { Env } from '../types';

export async function handleBootstrap(request: Request, env: Env): Promise<Response> {
  const denied = await requireAccess(request, env);
  if (denied) return denied;
  const { workspaceStore, tokenService, privateMetadataStore } = createPrimaryWorkspaceServices(env);
  let workspace;
  try {
    // TEMP-COMPAT[B3-15][remove-before=3.2.0] Beta migration only. Remove after verified v6 cutover.
    workspace = await workspaceStore.bootstrap(PRIMARY_WORKSPACE_ID, () => privateMetadataStore.finishMigration(PRIMARY_WORKSPACE_ID));
  } catch (error) {
    if (!(error instanceof WorkspaceNotFoundError)) throw error;
    try {
      await initializeEmptyWorkspace(workspaceStore, {
        workspaceId: PRIMARY_WORKSPACE_ID, revisionId: crypto.randomUUID(), createdAt: new Date().toISOString(),
      });
    } catch (conflict) {
      if (!(conflict instanceof WorkspaceAlreadyExistsError)) throw conflict;
    }
    workspace = await workspaceStore.read(PRIMARY_WORKSPACE_ID);
  }
  return jsonResponse({
    settings: await toPublicWorkspaceSettings(workspace, tokenService),
    state: { profiles: workspace.snapshot.profiles },
    revision: workspace.revision,
  });
}

export async function handleResetSubscriptionToken(request: Request, env: Env): Promise<Response> {
  const denied = await requireAccess(request, env);
  if (denied) return denied;
  const parsed = resetSubscriptionTokenRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errorResponse('Invalid settings request', 400, 'VALIDATION_FAILED');
  const services = createPrimaryWorkspaceServices(env);
  const result = await resetSubscriptionToken(services.workspaceStore, {
    workspaceId: PRIMARY_WORKSPACE_ID,
    expectedRevision: parsed.data.expectedRevision,
    revisionId: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
  });
  const response: WorkspaceSettingsResult = {
    ...await toPublicWorkspaceSettings(result, services.tokenService),
    revision: result.revision,
  };
  return jsonResponse(response);
}
