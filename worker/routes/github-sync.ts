import {
  githubSyncConnectionRequestSchema,
  syncOperationRequestSchema,
} from '../../shared';
import {
  connectGithubSync,
  disconnectGithubSync,
  readGithubSyncConnection,
} from '../application/sync/manage-sync-connection';
import {
  getDisconnectedWorkspaceSyncStatus,
  getWorkspaceSyncStatus,
  pullWorkspaceFromGithub,
  pushWorkspaceToGithub,
} from '../application/sync/sync-workspace';
import { createGithubSyncServices } from '../composition/github-sync-services';
import { requireAccess } from '../http/authenticate';
import { PRIMARY_WORKSPACE_ID } from '../domain/workspace/primary-workspace';
import { errorResponse, jsonResponse } from '../lib/security';
import type { Env } from '../types';

async function connectedDependencies(env: Env, workspaceId: string) {
  const services = createGithubSyncServices(env);
  const connected = await readGithubSyncConnection(services.privateMetadataStore, workspaceId);
  if (!connected.connection) return null;
  return {
    ...services,
    connection: connected.connection,
    gateway: services.gatewayFactory.create(connected.connection),
  };
}

export async function handleGetGithubSync(request: Request, env: Env): Promise<Response> {
  const denied = await requireAccess(request, env);
  if (denied) return denied;
  const services = createGithubSyncServices(env);
  const dependencies = await connectedDependencies(env, PRIMARY_WORKSPACE_ID);
  if (!dependencies) {
    return jsonResponse(await getDisconnectedWorkspaceSyncStatus(
      services.workspaceStore,
      await services.workspaceStore.read(PRIMARY_WORKSPACE_ID),
    ));
  }
  return jsonResponse(await getWorkspaceSyncStatus(dependencies, PRIMARY_WORKSPACE_ID));
}

export async function handlePutGithubSyncConnection(request: Request, env: Env): Promise<Response> {
  const denied = await requireAccess(request, env);
  if (denied) return denied;
  const parsed = githubSyncConnectionRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errorResponse('Invalid GitHub sync connection', 400, 'VALIDATION_FAILED');
  const services = createGithubSyncServices(env);
  return jsonResponse(await connectGithubSync(
    services.privateMetadataStore,
    services.gatewayFactory,
    PRIMARY_WORKSPACE_ID,
    parsed.data,
  ));
}

export async function handleDeleteGithubSyncConnection(request: Request, env: Env): Promise<Response> {
  const denied = await requireAccess(request, env);
  if (denied) return denied;
  return jsonResponse(await disconnectGithubSync(
    createGithubSyncServices(env).privateMetadataStore,
    PRIMARY_WORKSPACE_ID,
  ));
}

function notConnected(): Response {
  return errorResponse('GitHub sync repository is not connected', 409, 'SYNC_CONFLICT', undefined, {
    reason: 'GITHUB_NOT_CONNECTED',
  });
}

export async function handlePushGithubSync(request: Request, env: Env): Promise<Response> {
  const denied = await requireAccess(request, env);
  if (denied) return denied;
  const parsed = syncOperationRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errorResponse('Invalid GitHub sync push request', 400, 'VALIDATION_FAILED');
  const dependencies = await connectedDependencies(env, PRIMARY_WORKSPACE_ID);
  if (!dependencies) return notConnected();
  return jsonResponse(await pushWorkspaceToGithub(dependencies, {
    workspaceId: PRIMARY_WORKSPACE_ID,
    expectedRevision: parsed.data.expectedRevision,
    overwrite: parsed.data.resolution === 'overwrite',
  }));
}

export async function handlePullGithubSync(
  request: Request,
  env: Env,
): Promise<Response> {
  const denied = await requireAccess(request, env);
  if (denied) return denied;
  const parsed = syncOperationRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errorResponse('Invalid GitHub sync pull request', 400, 'VALIDATION_FAILED');
  const dependencies = await connectedDependencies(env, PRIMARY_WORKSPACE_ID);
  if (!dependencies) return notConnected();
  const result = await pullWorkspaceFromGithub(dependencies, {
    workspaceId: PRIMARY_WORKSPACE_ID,
    expectedRevision: parsed.data.expectedRevision,
    overwrite: parsed.data.resolution === 'overwrite',
  });
  return jsonResponse(result);
}
