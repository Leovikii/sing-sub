import { z } from 'zod';
import { backupLimit, formatBackup } from '../../shared/backup';
import { compareBackup, exportBackup, restoreBackup } from '../application/backup';
import { WorkspaceConflictError } from '../application/errors/workspace-conflict';
import { createPrimaryWorkspaceServices } from '../composition/primary-workspace-services';
import { requirePrimaryWorkspaceAuth } from '../http/authenticate';
import { fetchSubscription, publicTarget } from '../infrastructure/subscription/fetch';
import { errorResponse, jsonResponse } from '../lib/security';
import type { Env } from '../types';

const restore = z.strictObject({ text: z.string(), expectedRevision: z.string().min(1), confirm: z.literal(true) });
const preview = z.strictObject({ text: z.string() });

export async function handleBackup(request: Request, env: Env, action: 'download' | 'preview' | 'restore') {
  const auth = await requirePrimaryWorkspaceAuth(request, env);
  if (auth instanceof Response) return auth;
  const services = createPrimaryWorkspaceServices(env);
  const invalid = () => errorResponse('Invalid backup', 400, 'VALIDATION_FAILED');
  if (action === 'download') {
    const text = formatBackup(await exportBackup(auth.snapshot, services.privateMetadataStore));
    if (new TextEncoder().encode(text).length > backupLimit) return errorResponse('Backup too large', 413, 'VALIDATION_FAILED');
    return jsonResponse({ text });
  }
  const input = (action === 'restore' ? restore : preview).safeParse(await request.json().catch(() => null));
  if (!input.success || new TextEncoder().encode(input.data.text).length > backupLimit) return invalid();
  if ('expectedRevision' in input.data && typeof input.data.expectedRevision === 'string' && input.data.expectedRevision !== auth.revision) {
    throw new WorkspaceConflictError(input.data.expectedRevision, auth.revision);
  }
  const original = await exportBackup(auth.snapshot, services.privateMetadataStore);
  const checked = compareBackup(original, input.data.text, publicTarget);
  if (action === 'preview') return jsonResponse(checked.preview);
  if (checked.preview.issues.length) return invalid();
  const revision = checked.preview.changes.length
    ? await restoreBackup({ ...services, download: fetchSubscription }, auth, original, checked.data)
    : auth.revision;
  return jsonResponse({ revision });
}
