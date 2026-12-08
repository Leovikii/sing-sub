import type { WorkspaceSnapshot } from '../../shared';
import type { WorkspaceRead } from '../application/ports/workspace-store';
import { createPrimaryWorkspaceStore } from '../composition/primary-workspace-services';
import { PRIMARY_WORKSPACE_ID } from '../domain/workspace/primary-workspace';
import { cloudflareAccessFailure } from '../infrastructure/security/cloudflare-access';
import type { Env } from '../types';
import { requestIdFor } from '../lib/logging';
import { errorResponse } from '../lib/security';

export async function requireAccess(request: Request, env: Env): Promise<Response | null> {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
    const origin = request.headers.get('Origin');
    if ((origin && origin !== new URL(request.url).origin) || request.headers.get('Sec-Fetch-Site') === 'cross-site') {
      return errorResponse('Cross-origin write rejected', 403, 'FORBIDDEN');
    }
  }
  const reason = await cloudflareAccessFailure(request, env.ACCESS_ISSUER, env.ACCESS_AUDIENCE);
  if (!reason) return null;
  if (reason === 'ACCESS_KEYS_UNAVAILABLE') {
    return errorResponse('Cloudflare Access keys unavailable', 503, 'SERVICE_UNAVAILABLE', requestIdFor(request), { reason });
  }
  return errorResponse('Cloudflare Access required', 401, 'NOT_AUTHENTICATED', requestIdFor(request), { reason });
}

export async function requirePrimaryWorkspaceAuth(
  request: Request,
  env: Env,
): Promise<WorkspaceRead<WorkspaceSnapshot> | Response> {
  const denied = await requireAccess(request, env);
  return denied ?? createPrimaryWorkspaceStore(env).read(PRIMARY_WORKSPACE_ID);
}
