import { logEvent } from '../../lib/logging';
import { RemoteError, type RemoteSource, type RemoteStore } from '../../application/ports/remote-subscription';
import { remoteSubscriptionSchema, type RemoteSubscription, privateCredentialsSchema, type PrivateCredentials } from '../../../shared';
import { z } from 'zod';
import { WorkspaceConflictError } from '../../application/errors/workspace-conflict';
import { canonicalJson } from '../../domain/revisions/canonical-json';
import { r2ObjectKeys } from './r2-object-keys';
import type { R2BucketPort } from './r2-workspace-store';

const exportSchema = z.strictObject({ sourceRevision: z.string().min(1).max(128), exportedAt: z.iso.datetime() });
const observationsSchema = z.record(z.uuid(), remoteSubscriptionSchema.extend({ lastCheckedAt: z.iso.datetime() }));
const remoteDomain = 'sing-sub:remote-subscription:v1';
const encoder = new TextEncoder();
const storedCredentialsSchema = privateCredentialsSchema;

function encodeBase64(bytes: Uint8Array): string {
  return btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''));
}

function decodeBase64(value: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(value), char => char.charCodeAt(0));
}

export class R2PrivateMetadataStore implements RemoteStore {
  constructor(private readonly bucket: R2BucketPort, private readonly secret: string) {}

  // TEMP-COMPAT[B3-15][remove-before=3.2.0] Beta migration only. Remove after verified v6 cutover.
  async finishMigration(workspaceId: string) {
    const credentials = r2ObjectKeys.privateCredentials(workspaceId);
    const checks = r2ObjectKeys.remoteChecks(workspaceId);
    for (const key of [credentials, checks]) {
      const object = await this.bucket.get(key);
      if (!object) continue;
      const document = JSON.parse(await object.text());
      let changed = false;
      if (key === credentials) {
        if (document.workspaceId !== workspaceId) throw new RemoteError('REMOTE_CREDENTIAL');
        if (Object.hasOwn(document, 'github')) {
          delete document.github;
          changed = true;
        }
        storedCredentialsSchema.parse(document);
      } else {
        for (const entry of Object.values(document) as Record<string, unknown>[]) {
          if (!Object.hasOwn(entry, 'enabled')) continue;
          if (typeof entry.enabled !== 'boolean') throw new RemoteError('REMOTE_CREDENTIAL');
          if (!entry.enabled) entry.intervalHours = 0;
          delete entry.enabled;
          changed = true;
        }
        observationsSchema.parse(document);
      }
      if (changed && !await this.bucket.put(key, canonicalJson(document), {
        onlyIf: { etagMatches: object.etag }, httpMetadata: { contentType: 'application/json; charset=utf-8' },
      })) throw new WorkspaceConflictError('private', 'changed');
    }
  }

  private async credentialKey(workspaceId: string, domain: string): Promise<CryptoKey> {
    const input = encoder.encode(this.secret);
    if (input.byteLength < 32) throw new Error('Credential encryption requires a Worker signing secret of at least 32 bytes');
    const material = await crypto.subtle.importKey('raw', input, 'HKDF', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: encoder.encode(workspaceId), info: encoder.encode(domain) },
      material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
    );
  }

  async sealDav(workspace: string, directory: string, authorization: string) {
    const key = await this.credentialKey(workspace, 'sing-sub:webdav:v1');
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const additionalData = encoder.encode(directory);
    const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, key, encoder.encode(authorization));
    return { iv: encodeBase64(iv), ciphertext: encodeBase64(new Uint8Array(encrypted)) };
  }

  async openDav(workspace: string, directory: string, record: { iv: string; ciphertext: string }) {
    const key = await this.credentialKey(workspace, 'sing-sub:webdav:v1');
    const additionalData = encoder.encode(directory);
    const bytes = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decodeBase64(record.iv), additionalData },
      key, decodeBase64(record.ciphertext));
    return new TextDecoder().decode(bytes);
  }

  // Preserve unrelated encrypted subscriptions during partial updates.
  private async change<T>(key: string, schema: z.ZodType<T>, initial: () => NoInfer<T>, mutate: (value: T) => void) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const object = await this.bucket.get(key);
      const document = object ? schema.parse(JSON.parse(await object.text())) : initial();
      mutate(document);
      const written = await this.bucket.put(key, canonicalJson(schema.parse(document)), {
        onlyIf: object ? { etagMatches: object.etag } : { etagDoesNotMatch: '*' },
        httpMetadata: { contentType: 'application/json; charset=utf-8' },
      });
      if (written) return;
    }
    throw new WorkspaceConflictError('private', 'changed');
  }

  async lastExport(workspaceId: string) {
    const object = await this.bucket.get(r2ObjectKeys.lastExport(workspaceId));
    return object ? exportSchema.parse(JSON.parse(await object.text())) : null;
  }

  async recordExport(workspaceId: string, sourceRevision: string, exportedAt: string) {
    const record = { sourceRevision, exportedAt };
    await this.change(r2ObjectKeys.lastExport(workspaceId), exportSchema, () => record, current => {
      if (current.exportedAt <= exportedAt) Object.assign(current, record);
    });
  }

  private async changeSources(workspaceId: string, mutate: (sources: NonNullable<PrivateCredentials['remoteSubscriptions']>) => void) {
    await this.change(r2ObjectKeys.privateCredentials(workspaceId), storedCredentialsSchema,
      () => ({ schemaVersion: 1 as const, workspaceId, updatedAt: new Date().toISOString() }), document => {
        if (document.workspaceId !== workspaceId) throw new RemoteError('REMOTE_CREDENTIAL');
        mutate(document.remoteSubscriptions ??= {});
        if (!Object.keys(document.remoteSubscriptions).length) delete document.remoteSubscriptions;
      });
  }

  async stage(workspace: string, path: string, id: string, source: RemoteSource) {
    const key = await this.credentialKey(workspace, remoteDomain);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const additionalData = encoder.encode(JSON.stringify([remoteDomain, workspace, path, id]));
    const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, key, encoder.encode(JSON.stringify(source)));
    await this.changeSources(workspace, sources => {
      (sources[path] ??= {})[id] = { version: 1, iv: encodeBase64(iv), ciphertext: encodeBase64(new Uint8Array(encrypted)) };
    });
  }

  async source(workspace: string, path: string, id: string): Promise<RemoteSource> {
    try {
      const object = await this.bucket.get(r2ObjectKeys.privateCredentials(workspace));
      const stored = object && storedCredentialsSchema.parse(JSON.parse(await object.text()));
      const record = stored?.remoteSubscriptions?.[path]?.[id];
      if (!record || stored?.workspaceId !== workspace) throw new Error();
      const key = await this.credentialKey(workspace, remoteDomain);
      const additionalData = encoder.encode(JSON.stringify([remoteDomain, workspace, path, id]));
      const bytes = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decodeBase64(record.iv), additionalData },
        key, decodeBase64(record.ciphertext));
      return JSON.parse(new TextDecoder().decode(bytes)) as RemoteSource;
    } catch { throw new RemoteError('REMOTE_CREDENTIAL'); }
  }

  async discard(workspace: string, path: string, id: string) {
    try {
      await this.removeBinding(workspace, path, id);
    } catch {
      logEvent('warn', { operation: 'subscription.cleanup', reason: 'deferred' });
      try {
        await this.bucket.put(r2ObjectKeys.cleanupPrefix(workspace) + z.uuid().parse(id), JSON.stringify({ path, id }));
      } catch {
        logEvent('error', { operation: 'subscription.cleanup', reason: 'queue-unavailable' });
      }
    }
  }

  async retryCleanup(workspace: string, active: ReadonlySet<string>) {
    const prefix = r2ObjectKeys.cleanupPrefix(workspace);
    const pending = await this.bucket.list({ prefix, limit: 10 });
    for (const { key } of pending.objects) {
      try {
        const object = await this.bucket.get(key);
        if (!object) continue;
        const { path, id } = z.strictObject({ path: z.string(), id: z.uuid() }).parse(JSON.parse(await object.text()));
        if (key !== prefix + id || active.has(id)) continue;
        await this.removeBinding(workspace, path, id);
        await this.bucket.delete(key);
      } catch {
        logEvent('warn', { operation: 'subscription.cleanup', reason: 'retry' });
      }
    }
  }

  private async removeBinding(workspace: string, path: string, id: string) {
    await this.changeSources(workspace, sources => {
      if (!sources[path]) return;
      delete sources[path][id];
      if (!Object.keys(sources[path]).length) delete sources[path];
    });
    await this.change(r2ObjectKeys.remoteChecks(workspace), observationsSchema, () => ({}),
      states => { delete states[id]; });
  }

  async observations(workspace: string) {
    const object = await this.bucket.get(r2ObjectKeys.remoteChecks(workspace));
    return object ? observationsSchema.parse(JSON.parse(await object.text())) : {};
  }

  async observe(workspace: string, updates: Record<string, RemoteSubscription>) {
    await this.change(r2ObjectKeys.remoteChecks(workspace), observationsSchema, () => ({}),
      states => {
        for (const [id, update] of Object.entries(updates)) {
          if ((states[id]?.lastCheckedAt ?? '') <= (update.lastCheckedAt ?? '')) states[id] = { ...update, lastCheckedAt: update.lastCheckedAt! };
        }
      });
  }
}
