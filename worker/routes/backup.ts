import { z } from 'zod';
import { backupModules, backupLimit, formatBackup, parseBackup, validModules, type BackupModule } from '../../shared/backup';
import { compareBackup, exportBackup, prepareUndo, restoreBackup } from '../application/backup';
import { WorkspaceConflictError } from '../application/errors/workspace-conflict';
import { createPrimaryWorkspaceServices } from '../composition/primary-workspace-services';
import { requirePrimaryWorkspaceAuth } from '../http/authenticate';
import { fetchSubscription, publicTarget } from '../infrastructure/subscription/fetch';
import { errorResponse, jsonResponse } from '../lib/security';
import type { Env } from '../types';

const download = z.strictObject({ modules: z.custom<BackupModule[]>(validModules) }).optional();
const restore = z.strictObject({ text: z.string(), expectedRevision: z.string().min(1), confirm: z.literal(true) });
const undo = z.union([z.strictObject({}), restore.omit({ text: true })]);
const preview = z.strictObject({ text: z.string() });

export async function handleBackup(request: Request, env: Env, action: 'status' | 'undo' | 'download' | 'preview' | 'restore') {
  const startedAt = Date.now();
  const auth = await requirePrimaryWorkspaceAuth(request, env);
  if (auth instanceof Response) return auth;
  const services = createPrimaryWorkspaceServices(env);
  const invalid = () => errorResponse('Invalid backup', 400, 'VALIDATION_FAILED');
  const vault = services.privateMetadataStore;
  if (action === 'status') {
    const undoAt = auth.undo?.undoAt;
    try {
      const record = await vault.lastExport(auth.workspaceId);
      return jsonResponse({ undoAt, exportedAt: record?.exportedAt, current: record?.sourceRevision === auth.revision });
    } catch { return jsonResponse({ undoAt, unavailable: true }); }
  }
  if (action === 'download') {
    const selection = download.safeParse(request.body ? await request.json().catch(() => null) : undefined);
    if (!selection.success) return invalid();
    const text = formatBackup(await exportBackup(auth.snapshot, vault, selection.data?.modules));
    if (new TextEncoder().encode(text).length > backupLimit) return errorResponse('Backup too large', 413, 'VALIDATION_FAILED');
    if ((selection.data?.modules ?? backupModules).length === backupModules.length) {
      try { await vault.recordExport(auth.workspaceId, auth.revision, new Date(startedAt).toISOString()); }
      catch { return jsonResponse({ text, recordFailed: true }); }
    }
    return jsonResponse({ text });
  }
  const input = (action === 'undo' ? undo : action === 'restore' ? restore : preview)
    .safeParse(await request.json().catch(() => null));
  if (!input.success) return invalid();
  const body = input.data;
  if ('expectedRevision' in body && body.expectedRevision !== auth.revision) {
    throw new WorkspaceConflictError(body.expectedRevision, auth.revision);
  }
  let checked: Awaited<ReturnType<typeof prepareUndo>>;
  if ('text' in body) {
    if (new TextEncoder().encode(body.text).length > backupLimit) return invalid();
    const parsed = parseBackup(body.text);
    const original = parsed.issues.length ? { entries: [], sourceRevision: auth.revision }
      : await exportBackup(auth.snapshot, vault, parsed.data.modules);
    checked = { original, ...compareBackup(original, parsed, publicTarget, auth.snapshot) };
  } else {
    if (!auth.undo) return errorResponse('No previous edit', 404, 'NOT_FOUND');
    const target = await services.workspaceStore.readRevision(auth.workspaceId, auth.undo.undoRevision)
      .catch(() => null);
    if (!target) return errorResponse('Undo target unavailable', 422, 'VALIDATION_FAILED');
    checked = await prepareUndo(auth, target, vault, publicTarget);
  }
  if (!('confirm' in body)) return jsonResponse(checked.preview);
  if (checked.preview.issues.length) return invalid();
  const revision = checked.preview.changes.length
    ? await restoreBackup({ ...services, download: fetchSubscription }, auth, checked.original, checked.data)
    : auth.revision;
  return jsonResponse({ revision });
}
