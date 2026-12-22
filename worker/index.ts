import { handleDav, runDav } from './routes/webdav';
import { handleBackup } from './routes/backup';
import { handleRemoteNodes } from './routes/remote-nodes';
import { createPrimaryWorkspaceServices } from './composition/primary-workspace-services';
import { refreshRemote } from './application/commands/subscription/refresh';
import { scheduledDownloader } from './infrastructure/subscription/fetch';
import { handlePutMetadata } from './routes/metadata';
import type { Env } from './types';
import { handleBootstrap, handleResetSubscriptionToken } from './routes/auth';
import { handleGetState, handlePutState, handlePreview } from './routes/profiles';
import { handleGetAssets, handleGetFile, handleEditorResources, handlePutFile, handleDeleteFile } from './routes/assets';
import { handleSubscription } from './routes/sub';
import { addSecurityHeaders, errorResponse } from './lib/security';
import { toErrorResponse } from './lib/http-errors';
import { createRequestId, logEvent, withRequestId } from './lib/logging';
import { PRIMARY_WORKSPACE_ID } from './domain/workspace/primary-workspace';
import { R2RetentionService, RetentionHeadChangedError } from './infrastructure/r2/r2-retention-service';
import { r2BudgetConfigFromEnvironment, R2UsageBudgetService } from './infrastructure/r2/r2-usage-budget';
// TEMP-COMPAT[B3-15][remove-before=3.2.0] Beta migration only. Remove after verified v6 cutover.
import { MigrationPendingError } from './infrastructure/r2/r2-workspace-store';
import { WorkspaceNotFoundError } from './infrastructure/r2/r2-workspace-errors';

export default {
  async scheduled(controller: ScheduledController, env: Env): Promise<void> {
    if (controller.cron !== '17 3 * * *') return;
    let refreshFailed = false;
    let refreshed: import('../shared').WorkspaceSnapshot | undefined;
    try {
      const services = createPrimaryWorkspaceServices(env);
      const current = await services.workspaceStore.read(PRIMARY_WORKSPACE_ID);
      const active = new Set(Object.values(current.snapshot.metadata.entities)
        .flatMap(entry => entry.editor?.remoteSubscription ? [entry.editor.remoteSubscription.bindingId] : []));
      await services.privateMetadataStore.retryCleanup(PRIMARY_WORKSPACE_ID, active)
        .catch(() => logEvent('warn', { operation: 'subscription.cleanup', reason: 'list-failed' }));
      await refreshRemote({ ...services, download: scheduledDownloader() },
        PRIMARY_WORKSPACE_ID, new Date(controller.scheduledTime ?? Date.now()).toISOString(), undefined, undefined, current);
      refreshed = current.snapshot;
    } catch (error) {
      // TEMP-COMPAT[B3-15][remove-before=3.2.0] Beta migration only. Remove after verified v6 cutover.
      if (error instanceof MigrationPendingError) return;
      refreshFailed = !(error instanceof WorkspaceNotFoundError);
    }
    try {
      const result = await runDav(env, 'cron', refreshed);
      if ('failure' in result) logEvent('warn', { operation: 'webdav.sync', reason: result.failure });
    } catch {
      logEvent('warn', { operation: 'webdav.sync', reason: 'failed' });
    }
    const retention = new R2RetentionService(env.WORKSPACE_BUCKET);
    const budget = new R2UsageBudgetService(env.WORKSPACE_BUCKET, r2BudgetConfigFromEnvironment(env));
    try {
      const report = await retention.pruneWorkspace(PRIMARY_WORKSPACE_ID);
      if (report.deletedRevisions) logEvent('log', { operation: 'workspace.retention', revisionsDeleted: report.deletedRevisions });
    } catch (error) {
      if (error instanceof RetentionHeadChangedError) {
        logEvent('warn', { operation: 'workspace.retention', reason: 'head-changed' });
      } else if (!(error instanceof WorkspaceNotFoundError)) throw error;
    }
    const usage = await budget.measure();
    if (usage.level !== 'normal') {
      logEvent('warn', { operation: 'workspace.storage', level: usage.level, totalBytes: usage.totalBytes, objectCount: usage.objectCount });
    }
    if (refreshFailed) throw new Error('Scheduled subscription refresh failed');
  },

  async fetch(request: Request, env: Env, context?: ExecutionContext): Promise<Response> {
    const requestId = createRequestId(request);
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    let response: Response;

    try {
      if (path === '/api/bootstrap' && method === 'GET') {
        response = await handleBootstrap(request, env);
      } else if (['/api/nodes/remote', '/api/nodes/remote/preview', '/api/nodes/remote/refresh'].includes(path)) {
        response = await handleRemoteNodes(request, env);
      } else if (path === '/api/backup/webdav' && (method === 'GET' || method === 'POST')) {
        response = await handleDav(request, env);
      } else if (path === '/api/backup/status' && method === 'GET') {
        response = await handleBackup(request, env, 'status');
      } else if (path === '/api/backup/undo' && method === 'POST') {
        response = await handleBackup(request, env, 'undo');
      } else if (path === '/api/backup/download' && method === 'POST') {
        response = await handleBackup(request, env, 'download');
      } else if (path === '/api/backup/preview' && method === 'POST') {
        response = await handleBackup(request, env, 'preview');
      } else if (path === '/api/backup/restore' && method === 'POST') {
        response = await handleBackup(request, env, 'restore');
      } else if (path === '/api/subscription-token/reset' && method === 'POST') {
        response = await handleResetSubscriptionToken(request, env);
      } else if (path === '/api/metadata' && method === 'PUT') {
        response = await handlePutMetadata(request, env);
      } else if (path === '/api/state' && method === 'GET') {
        response = await handleGetState(request, env);
      } else if (path === '/api/state' && method === 'PUT') {
        response = await handlePutState(request, env);
      } else if (path === '/api/preview' && method === 'POST') {
        response = await handlePreview(request, env);
      } else if (path === '/api/assets' && method === 'GET') {
        response = await handleGetAssets(request, env);
      } else if (path === '/api/file' && method === 'GET') {
        response = await handleGetFile(request, env);
      } else if (path === '/api/assets/selection' && method === 'POST') {
        response = await handleEditorResources(request, env);
      } else if (path === '/api/file' && method === 'PUT') {
        response = await handlePutFile(request, env);
      } else if (path === '/api/file' && method === 'DELETE') {
        response = await handleDeleteFile(request, env);
      } else if (path.startsWith('/sub/') && path.endsWith('.json') && method === 'GET') {
        const parts = path.slice(5, -5).split('/');
        if (parts.length === 2) {
          response = await handleSubscription(request, env, parts[0], parts[1], context);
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
    if (path === '/api/file' || path.startsWith('/sub/') || path.startsWith('/api/backup/')) secured.headers.set('Cache-Control', 'private, no-store');
    return secured;
  },
}
