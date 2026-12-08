import { metadataCommandSchema } from '../../shared';
import { saveMetadata } from '../application/commands/save-metadata';
import { createPrimaryWorkspaceServices } from '../composition/primary-workspace-services';
import { requireAccess } from '../http/authenticate';
import { PRIMARY_WORKSPACE_ID } from '../domain/workspace/primary-workspace';
import { errorResponse, jsonResponse } from '../lib/security';
import type { Env } from '../types';

export async function handlePutMetadata(request: Request, env: Env): Promise<Response> {
  const denied = await requireAccess(request, env);
  if (denied) return denied;
  const parsed = metadataCommandSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errorResponse('Invalid metadata command', 400, 'VALIDATION_FAILED');
  try {
    const result = await saveMetadata(createPrimaryWorkspaceServices(env).workspaceStore, {
      ...parsed.data, workspaceId: PRIMARY_WORKSPACE_ID, revisionId: crypto.randomUUID(), createdAt: new Date().toISOString(),
    });
    return jsonResponse({ revision: result.revision });
  } catch (error) {
    if (error instanceof RangeError) return errorResponse('Invalid metadata target or order', 400, 'VALIDATION_FAILED');
    throw error;
  }
}
