import { updateSettingsRequestSchema, type WorkspaceSettingsResult } from '../../shared';
import { toPublicWorkspaceSettings } from '../application/auth/public-workspace-settings';
import { initializeEmptyWorkspace } from '../application/commands/workspace/initialize-empty-workspace';
import { updateWorkspaceSettings } from '../application/commands/settings/update-settings';
import { createPrimaryWorkspaceServices } from '../composition/primary-workspace-services';
import { PRIMARY_WORKSPACE_ID } from '../domain/workspace/primary-workspace';
import { WorkspaceAlreadyExistsError, WorkspaceNotFoundError } from '../infrastructure/r2/r2-workspace-errors';
import { requireAccess, requirePrimaryWorkspaceAuth } from '../http/authenticate';
import { errorResponse, jsonResponse } from '../lib/security';
import type { Env } from '../types';

async function publicSettings(workspace: Parameters<typeof toPublicWorkspaceSettings>[0], env: Env) {
  return toPublicWorkspaceSettings(workspace, createPrimaryWorkspaceServices(env).tokenService);
}

export async function handleBootstrap(request: Request, env: Env): Promise<Response> {
  const denied = await requireAccess(request, env);
  if (denied) return denied;
  const { workspaceStore, tokenService } = createPrimaryWorkspaceServices(env);
  let workspace;
  try {
    workspace = await workspaceStore.read(PRIMARY_WORKSPACE_ID);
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

export async function handleGetSettings(request: Request, env: Env): Promise<Response> {
  const workspace = await requirePrimaryWorkspaceAuth(request, env);
  if (workspace instanceof Response) return workspace;
  return jsonResponse(await publicSettings(workspace, env));
}

export async function handlePutSettings(request: Request, env: Env): Promise<Response> {
  const workspace = await requirePrimaryWorkspaceAuth(request, env);
  if (workspace instanceof Response) return workspace;
  const parsed = updateSettingsRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errorResponse('Invalid settings request', 400, 'VALIDATION_FAILED');
  const services = createPrimaryWorkspaceServices(env);
  const result = await updateWorkspaceSettings(services.workspaceStore, {
    workspaceId: workspace.workspaceId,
    expectedRevision: parsed.data.expectedRevision,
    revisionId: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    rotateSubscriptionToken: parsed.data.rotateSubscriptionToken,
  });
  const snapshot = await services.workspaceStore.readRevision(workspace.workspaceId, result.revision);
  const response: WorkspaceSettingsResult = {
    ...await toPublicWorkspaceSettings({ ...workspace, revision: result.revision, snapshot }, services.tokenService),
    revision: result.revision,
  };
  return jsonResponse(response);
}
