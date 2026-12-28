import type { WorkspaceSnapshot } from '../../shared';
import { z } from 'zod';
import { formatBackup, parseBackup } from '../../shared/backup';
import type { DavCommand, DavResult, DavStatus } from '../../shared/webdav';
import { RemoteError } from '../application/ports/remote-subscription';
import { compareBackup, exportBackup, restoreBackup } from '../application/backup';
import { createPrimaryWorkspaceServices } from '../composition/primary-workspace-services';
import { PRIMARY_WORKSPACE_ID as workspace } from '../domain/workspace/primary-workspace';
import { requireAccess } from '../http/authenticate';
import { r2ObjectKeys } from '../infrastructure/r2/r2-object-keys';
import { fetchSubscription, publicTarget } from '../infrastructure/subscription/fetch';
import { davClient, davDirectory, DavError } from '../infrastructure/webdav';
import { HttpError } from '../lib/http-errors';
import { errorResponse, jsonResponse } from '../lib/security';
import type { Env } from '../types';

const version = z.string().max(128);
const command = z.union([
  z.strictObject({ action: z.literal('connect'), version, directory: z.string().min(1).max(2048),
    username: z.string().min(1).max(256).regex(/^[^:\r\n]+$/), password: z.string().min(1).max(2048) }),
  z.strictObject({ action: z.enum(['sync', 'preview', 'disconnect']), version }),
  z.strictObject({ action: z.enum(['pull', 'overwrite']), version, expectedRevision: z.string().min(1), confirm: z.literal(true) }),
]);
const connection = z.strictObject({
  directory: z.string(), iv: z.string(), ciphertext: z.string(),
  baseline: z.strictObject({ revision: z.string(), tag: z.string(), syncedAt: z.string() }).optional(),
  pause: z.enum(['changed', 'missing', 'auth', 'unsupported', 'uncertain']).optional(),
  observed: z.string().nullable().optional(),
});
const stored = z.strictObject({ id: z.uuid(), connection: connection.optional() });
type Connection = z.infer<typeof connection>;
const conflict = () => new HttpError(409, 'REVISION_CONFLICT', 'Review again');

export async function handleDav(request: Request, env: Env) {
  const denied = await requireAccess(request, env);
  if (denied) return denied;
  if (request.method === 'GET') return jsonResponse(await runDav(env, 'status'));
  const input = command.safeParse(await request.json().catch(() => null));
  if (!input.success) return errorResponse('Invalid request', 400, 'VALIDATION_FAILED');
  try { return jsonResponse(await runDav(env, input.data)); }
  catch (error) {
    if (!(error instanceof DavError)) throw error;
    return jsonResponse({ failure: error.reason === 'changed' ? 'retry' : error.reason } satisfies DavResult);
  }
}

export async function runDav(env: Env, input: DavCommand | 'cron' | 'status', cached?: WorkspaceSnapshot): Promise<DavResult | DavStatus> {
  const bucket = env.WORKSPACE_BUCKET;
  const key = r2ObjectKeys.webdav(workspace);
  const object = await bucket.get(key);
  let etag = object?.etag;
  const saved = object ? stored.parse(JSON.parse(await object.text())) : undefined;
  let config = saved?.connection;
  if (input === 'cron' && (!config || config.pause)) return {};
  if (typeof input !== 'string' && input.version !== (saved?.id ?? '')) throw conflict();
  async function save(value?: Connection) {
    const id = crypto.randomUUID();
    const written = await bucket.put(key, JSON.stringify({ id, connection: value }), {
      onlyIf: etag ? { etagMatches: etag } : { etagDoesNotMatch: '*' },
      httpMetadata: { contentType: 'application/json; charset=utf-8' },
    });
    if (!written) throw conflict();
    etag = written.etag;
    return id;
  }
  const services = createPrimaryWorkspaceServices(env);
  const { workspaceStore, privateMetadataStore: vault } = services;
  const head = await workspaceStore.readHead(workspace);
  const revision = head.document.currentRevision;
  if (input === 'status') return {
    version: saved?.id ?? '', revision, directory: config?.directory, syncedAt: config?.baseline?.syncedAt,
    undoAt: head.undo?.undoAt,
    state: !config ? 'off' : config.pause ?? (config.baseline?.revision === revision ? 'current' : 'pending'),
  };
  const action = input === 'cron' ? 'sync' : input.action;
  if (action === 'disconnect') {
    await save();
    return {};
  }
  if (typeof input !== 'string' && 'expectedRevision' in input && input.expectedRevision !== revision) throw conflict();

  let client: ReturnType<typeof davClient>;
  if (input !== 'cron' && input.action === 'connect') {
    const directory = davDirectory(input.directory);
    const bytes = new TextEncoder().encode(input.username + ':' + input.password);
    const authorization = 'Basic ' + btoa(String.fromCharCode(...bytes));
    client = davClient(directory, authorization);
    await client.probe();
    // Re-entering credentials must not silently recreate a deleted backup.
    const reconnect = config?.directory === directory;
    config = { directory, ...await vault.sealDav(workspace, directory, authorization),
      pause: reconnect ? 'uncertain' : undefined };
    await save(config);
  } else {
    if (!config) throw conflict();
    let validated: string;
    try { validated = davDirectory(config.directory); }
    catch {
      await save({ ...config, pause: 'unsupported' });
      return { failure: 'unsupported' };
    }
    if (validated !== config.directory) {
      await save({ ...config, pause: 'unsupported' });
      return { failure: 'unsupported' };
    }
    if (config.pause === 'auth' || config.pause === 'unsupported') return { failure: config.pause };
    const authorization = await vault.openDav(workspace, config.directory, config).catch(() => null);
    if (!authorization) {
      await save({ ...config, pause: 'auth' });
      return { failure: 'auth' };
    }
    client = davClient(config.directory, authorization);
  }

  const current = config;
  const base = current.baseline;
  const remember = (tag: string, local: string) => save({ ...current, pause: undefined, observed: undefined,
    baseline: { revision: local, tag, syncedAt: new Date().toISOString() } });
  const pause = (tag: string | null) => save({ ...current, pause: tag === null ? 'missing' : 'changed', observed: tag });
  const readLocal = () => cached?.revisionId === revision && input === 'cron'
    ? { workspaceId: workspace, revision, snapshot: cached }
    : workspaceStore.readCurrent(head);
  const reviewing = action === 'preview' || action === 'pull' || action === 'overwrite';
  let tag: string | null = null;
  try {
    tag = await client.version();
    const compare = !reviewing && !!base && tag !== null && tag !== base.tag;
    if (reviewing) {
      if (current.observed !== tag || !['changed', 'missing'].includes(current.pause ?? '')) {
        await pause(tag);
        throw conflict();
      }
    } else if (!compare) {
      if (current.pause === 'uncertain' || (!base && tag) || (!tag && (base || current.pause))) {
        await pause(tag);
        return {};
      }
      if (base?.revision === revision) {
        if (current.pause) await save({ ...current, observed: undefined, pause: undefined });
        return {};
      }
    }

    if (compare || action === 'preview' || action === 'pull') {
      if (!tag) throw conflict();
      const remote = await client.read(tag, action !== 'pull');
      tag = remote.tag;
      const parsed = parseBackup(remote.text);
      if (parsed.version !== 3 || parsed.data.modules || parsed.issues.length) throw new DavError('invalid');
      const local = await readLocal();
      const original = await exportBackup(local.snapshot, vault);
      const checked = compareBackup(original, parsed, publicTarget, local.snapshot);
      if (checked.preview.issues.length) throw new DavError('invalid');
      if (compare) {
        if (checked.preview.changes.length) await pause(tag);
        else await remember(tag, revision);
        return {};
      }
      if (action === 'preview') {
        checked.preview.stale = false;
        const version = current.observed === tag ? saved?.id : await pause(tag);
        return { preview: checked.preview, version };
      }
      if ((await bucket.head(key))?.etag !== etag) throw conflict();
      const result = checked.preview.changes.length
        ? await restoreBackup({ ...services, download: fetchSubscription }, local, { original, ...checked })
        : revision;
      try { await remember(tag, result); }
      catch {
        await client.version().catch(() => null);
        return { recordFailed: true };
      }
      return {};
    }

    const { snapshot } = await readLocal();
    const body = formatBackup(await exportBackup(snapshot, vault));
    // Reserve this connection before sending a write. A lost response or failed
    // commit leaves it paused, and a competing request cannot reuse the old ETag.
    await save({ ...current, pause: 'uncertain', observed: undefined });
    const next = await client.put(tag, body);
    try { await remember(next, revision); }
    catch { throw new DavError('uncertain'); }
    return {};
  } catch (error) {
    if (error instanceof RemoteError) return { failure: 'invalid' };
    if (!(error instanceof DavError)) throw error;
    const reason = error.reason;
    if (reason === 'changed' || reason === 'uncertain') {
      const observed = await client.version().catch(() => undefined);
      if (observed === undefined) await save({ ...current, pause: 'uncertain', observed: undefined });
      else await pause(observed);
      if (reviewing && reason === 'changed') throw conflict();
      return reason === 'uncertain' ? { failure: reason } : {};
    }
    if (reason === 'invalid' && tag && action !== 'overwrite') await pause(tag);
    else if (reason === 'auth' || reason === 'unsupported') await save({ ...current, pause: reason, observed: undefined });
    else if (etag !== object?.etag) await save(current);
    return { failure: reason };
  }
}
