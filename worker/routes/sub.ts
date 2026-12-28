import { authenticateSubscriptionAccess } from '../application/auth/subscription-access';
import type { CachedPayload, RevisionedCacheIdentity } from '../application/ports/response-cache';
import { createPrimaryWorkspaceServices } from '../composition/primary-workspace-services';
import { CacheApiResponseCache } from '../infrastructure/cache/cache-api-response-cache';
import { buildProfileFromWorkspace } from '../lib/workspace-builder';
import { ProfileBuildValidationError } from '../lib/builder';
import { errorResponse } from '../lib/security';
import type { Env } from '../types';
import { WorkspaceNotFoundError } from '../infrastructure/r2/r2-workspace-errors';
import { SUBSCRIPTION_TOKEN_PATTERN } from '../application/ports/auth-token-service';
import { SAFE_ENTITY_NAME } from '../../shared';

const ALLOWED_UA_PATTERNS = ['sing-box', 'SFI', 'SFA', 'SFM', 'SFT'];
const CACHE_TTL_SECONDS = 86400;

function subscriptionResponse(config: string | Uint8Array<ArrayBuffer>): Response {
  return new Response(config, {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Profile-Update-Interval': '1',
    },
  });
}

async function subscriptionWorkspace(token: string, env: Env) {
  try {
    const services = createPrimaryWorkspaceServices(env);
    return await authenticateSubscriptionAccess(token, services.workspaceStore, services.tokenService);
  } catch (error) {
    if (error instanceof WorkspaceNotFoundError) return null;
    throw error;
  }
}

function responseCache(): CacheApiResponseCache | null {
  try {
    return new CacheApiResponseCache(caches.default);
  } catch {
    return null;
  }
}

async function cacheGet(identity: RevisionedCacheIdentity): Promise<CachedPayload | null> {
  try {
    return await responseCache()?.get(identity) || null;
  } catch {
    return null;
  }
}

async function cachePut(identity: RevisionedCacheIdentity, payload: CachedPayload): Promise<void> {
  try {
    await responseCache()?.put(identity, payload, CACHE_TTL_SECONDS);
  } catch {
    // Cache API is disposable; source data remains authoritative.
  }
}

export async function handleSubscription(
  request: Request,
  env: Env,
  token: string,
  name: string,
  context?: ExecutionContext,
): Promise<Response> {
  const userAgent = request.headers.get('User-Agent') || '';
  if (!ALLOWED_UA_PATTERNS.some(pattern => userAgent.includes(pattern))) {
    return errorResponse('Forbidden', 403, 'FORBIDDEN');
  }
  if (name.length > 128 || !SAFE_ENTITY_NAME.test(name)) return errorResponse('Invalid subscription link', 400, 'VALIDATION_FAILED');
  if (!SUBSCRIPTION_TOKEN_PATTERN.test(token)) return errorResponse('Invalid subscription link', 404, 'NOT_FOUND');
  const authorized = await subscriptionWorkspace(token, env);
  if (!authorized) return errorResponse('Invalid subscription link', 404, 'NOT_FOUND');

  const identity: RevisionedCacheIdentity = {
    version: 5,
    workspaceId: authorized.workspaceId,
    revision: authorized.revision,
    entityId: name,
  };
  const cached = await cacheGet(identity);
  if (cached) return subscriptionResponse(cached.body);

  const workspace = await authorized.loadSnapshot();
  const profile = workspace.snapshot.profiles.find(candidate => candidate.name === name);
  if (!profile) return errorResponse('Profile not found', 404, 'NOT_FOUND');

  let config: string;
  try {
    config = await buildProfileFromWorkspace(profile, workspace.snapshot);
  } catch (error) {
    if (error instanceof ProfileBuildValidationError) return errorResponse(error.message, 400, 'VALIDATION_FAILED');
    throw error;
  }
  const cacheWrite = cachePut(identity, {
    body: new Uint8Array(new TextEncoder().encode(config)),
    contentType: 'application/json; charset=utf-8',
  });
  if (context) context.waitUntil(cacheWrite);
  else await cacheWrite;
  return subscriptionResponse(config);
}
