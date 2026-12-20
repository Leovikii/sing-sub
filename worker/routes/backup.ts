import { z } from 'zod';
import { backupLimit, formatBackup, parseBackup, validModules, type BackupModule } from '../../shared/backup';
import { compareBackup, exportBackup, restoreBackup } from '../application/backup';
import { WorkspaceConflictError } from '../application/errors/workspace-conflict';
import { createPrimaryWorkspaceServices } from '../composition/primary-workspace-services';
import { requirePrimaryWorkspaceAuth } from '../http/authenticate';
import { fetchSubscription, publicTarget } from '../infrastructure/subscription/fetch';
import { errorResponse, jsonResponse } from '../lib/security';
import type { Env } from '../types';

const download = z.strictObject({ modules: z.custom<BackupModule[]>(validModules) }).optional();
const restore = z.strictObject({ text: z.string(), expectedRevision: z.string().min(1), confirm: z.literal(true) });
const preview = z.strictObject({ text: z.string() });

export async function handleBackup(request: Request, env: Env, action: 'download' | 'preview' | 'restore') {
  const auth = await requirePrimaryWorkspaceAuth(request, env);
  if (auth instanceof Response) return auth;
  const services = createPrimaryWorkspaceServices(env);
  const invalid = () => errorResponse('Invalid backup', 400, 'VALIDATION_FAILED');
  if (action === 'download') {
    const selection = download.safeParse(request.body ? await request.json().catch(() => null) : undefined);
    if (!selection.success) return invalid();
    const text = formatBackup(await exportBackup(auth.snapshot, services.privateMetadataStore, selection.data?.modules));
    if (new TextEncoder().encode(text).length > backupLimit) return errorResponse('Backup too large', 413, 'VALIDATION_FAILED');
    return jsonResponse({ text });
  }
  const input = (action === 'restore' ? restore : preview).safeParse(await request.json().catch(() => null));
  if (!input.success || new TextEncoder().encode(input.data.text).length > backupLimit) return invalid();
  if ('expectedRevision' in input.data && typeof input.data.expectedRevision === 'string' && input.data.expectedRevision !== auth.revision) {
    throw new WorkspaceConflictError(input.data.expectedRevision, auth.revision);
  }
  const parsed = parseBackup(input.data.text);
  const original = parsed.issues.length ? { entries: [], sourceRevision: auth.revision }
    : await exportBackup(auth.snapshot, services.privateMetadataStore, parsed.data.modules);
  const checked = compareBackup(original, parsed, publicTarget, auth.snapshot);
  if (action === 'preview') return jsonResponse(checked.preview);
  if (checked.preview.issues.length) return invalid();
  const revision = checked.preview.changes.length
    ? await restoreBackup({ ...services, download: fetchSubscription }, auth, original, checked.data)
    : auth.revision;
  return jsonResponse({ revision });
}
