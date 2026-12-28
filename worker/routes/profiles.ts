import { profileSchema, putStateRequestSchema } from '../../shared';
import { saveProfiles } from '../application/commands/profiles/save-profiles';
import { createPrimaryWorkspaceServices } from '../composition/primary-workspace-services';
import { requireAccess, requirePrimaryWorkspaceAuth } from '../http/authenticate';
import { PRIMARY_WORKSPACE_ID } from '../domain/workspace/primary-workspace';
import { ProfileBuildValidationError } from '../lib/builder';
import { buildProfileFromWorkspace } from '../lib/workspace-builder';
import { errorResponse, jsonResponse } from '../lib/security';
import type { Env } from '../types';

export async function handleGetState(request: Request, env: Env): Promise<Response> {
  const auth = await requirePrimaryWorkspaceAuth(request, env);
  if (auth instanceof Response) return auth;
  return jsonResponse({ state: { profiles: auth.snapshot.profiles }, revision: auth.revision });
}

export async function handlePutState(request: Request, env: Env): Promise<Response> {
  const denied = await requireAccess(request, env);
  if (denied) return denied;
  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > 8 * 1024 * 1024) {
    return errorResponse('Profile state too large', 413, 'VALIDATION_FAILED');
  }
  let body: unknown = null;
  try { body = JSON.parse(raw); } catch { /* validated below */ }
  const parsed = putStateRequestSchema.safeParse(body);
  if (!parsed.success) return errorResponse('Invalid profile state', 400, 'VALIDATION_FAILED');

  const result = await saveProfiles(createPrimaryWorkspaceServices(env).workspaceStore, {
    workspaceId: PRIMARY_WORKSPACE_ID,
    expectedRevision: parsed.data.expectedRevision,
    revisionId: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    state: parsed.data.state,
    profileName: parsed.data.profileName, oldProfileName: parsed.data.oldProfileName,
  });
  return jsonResponse({ revision: result.revision, state: result.state });
}

export async function handlePreview(request: Request, env: Env): Promise<Response> {
  const auth = await requirePrimaryWorkspaceAuth(request, env);
  if (auth instanceof Response) return auth;
  const parsed = profileSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errorResponse('Invalid profile', 400, 'VALIDATION_FAILED');
  try {
    return jsonResponse({
      content: await buildProfileFromWorkspace(parsed.data, auth.snapshot),
    });
  } catch (error) {
    if (error instanceof ProfileBuildValidationError) return errorResponse(error.message, 400, 'VALIDATION_FAILED');
    throw error;
  }
}
