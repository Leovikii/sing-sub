import { handlePutMetadata } from './routes/metadata';
import type { Env } from './types';
import { handleBootstrap, handleGetSettings, handlePutSettings } from './routes/auth';
import { handleGetState, handlePutState, handlePreview } from './routes/profiles';
import { handleGetAssets, handleGetFile, handleGetTemplate, handlePutFile, handleDeleteFile } from './routes/assets';
import { handleSubscription } from './routes/sub';
import {
  handleDeleteGithubSyncConnection,
  handleGetGithubSync,
  handlePullGithubSync,
  handlePushGithubSync,
  handlePutGithubSyncConnection,
} from './routes/github-sync';
import { addSecurityHeaders, errorResponse } from './lib/security';
import { toErrorResponse } from './lib/http-errors';
import { createRequestId, logEvent, withRequestId } from './lib/logging';

export default {
  async fetch(request: Request, env: Env, _context?: ExecutionContext): Promise<Response> {
    const requestId = createRequestId(request);
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    let response: Response;

    try {
      if (path === '/api/bootstrap' && method === 'GET') {
        response = await handleBootstrap(request, env);
      } else if (path === '/api/settings' && method === 'GET') {
        response = await handleGetSettings(request, env);
      } else if (path === '/api/settings' && method === 'PUT') {
        response = await handlePutSettings(request, env);
      } else if (path === '/api/github-sync' && method === 'GET') {
        response = await handleGetGithubSync(request, env);
      } else if (path === '/api/github-sync/connection' && method === 'PUT') {
        response = await handlePutGithubSyncConnection(request, env);
      } else if (path === '/api/github-sync/connection' && method === 'DELETE') {
        response = await handleDeleteGithubSyncConnection(request, env);
      } else if (path === '/api/github-sync/push' && method === 'POST') {
        response = await handlePushGithubSync(request, env);
      } else if (path === '/api/github-sync/pull' && method === 'POST') {
        response = await handlePullGithubSync(request, env);
      } else if (path === '/api/metadata' && method === 'PUT') {
        response = await handlePutMetadata(request, env);
      } else if (path === '/api/state' && method === 'GET') {
        response = await handleGetState(request, env);
      } else if (path === '/api/state' && method === 'PUT') {
        response = await handlePutState(request, env);
      } else if (path.startsWith('/api/preview/') && method === 'GET') {
        const name = path.slice(13).replace(/\.json$/, '');
        response = await handlePreview(request, env, name);
      } else if (path === '/api/preview' && method === 'POST') {
        response = await handlePreview(request, env, '');
      } else if (path === '/api/assets' && method === 'GET') {
        response = await handleGetAssets(request, env);
      } else if (path === '/api/file' && method === 'GET') {
        response = await handleGetFile(request, env);
      } else if (path === '/api/template' && method === 'GET') {
        response = await handleGetTemplate(request, env);
      } else if (path === '/api/file' && method === 'PUT') {
        response = await handlePutFile(request, env);
      } else if (path === '/api/file' && method === 'DELETE') {
        response = await handleDeleteFile(request, env);
      } else if (path.startsWith('/sub/') && path.endsWith('.json') && method === 'GET') {
        const parts = path.slice(5, -5).split('/');
        if (parts.length === 2) {
          response = await handleSubscription(request, env, parts[0], parts[1]);
        } else {
          response = errorResponse('Invalid subscription URL', 400);
        }
      } else if (path.startsWith('/api/') || path.startsWith('/sub/') || path === '/rules' || path.startsWith('/rules/') ||
                 path === '/internal/srs-jobs' || path.startsWith('/internal/srs-jobs/')) {
        response = errorResponse('Not found', 404);
      } else {
        response = new Response(null, { status: 404 });
      }
    } catch (e) {
      response = toErrorResponse(e, requestId);
      if (response.status >= 500) {
        logEvent('error', { operation: 'worker.request', requestId, status: 'failed', path, method, errorCode: 'INTERNAL_ERROR' });
      }
    }

    const secured = withRequestId(addSecurityHeaders(response), requestId);
    if (path.startsWith('/api/')) secured.headers.set('Cache-Control', 'no-store');
    return secured;
  },
}
