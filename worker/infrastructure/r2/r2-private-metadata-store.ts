import { RemoteError, type RemoteSource, type RemoteStore } from '../../application/ports/remote-subscription';
import { remoteSubscriptionSchema, type RemoteSubscription, privateCredentialsSchema, type PrivateCredentials } from '../../../shared';
import { z } from 'zod';
import { WorkspaceConflictError } from '../../application/errors/workspace-conflict';
import type {
  PrivateCredentialsRead,
  PrivateMetadataStore,
} from '../../application/ports/private-metadata-store';
import { canonicalJson } from '../../domain/revisions/canonical-json';
import { r2ObjectKeys } from './r2-object-keys';
import { WorkspaceStorageCorruptError } from './r2-workspace-errors';
import type { R2BucketPort } from './r2-workspace-store';

const encryptionDomain = 'sing-sub:github-pat:v1';
const observationsSchema = z.record(z.uuid(), remoteSubscriptionSchema.extend({ lastCheckedAt: z.iso.datetime() }));
const remoteDomain = 'sing-sub:remote-subscription:v1';
const encoder = new TextEncoder();
const encryptedPatSchema = z.object({
  version: z.literal(1),
  iv: z.base64(),
  ciphertext: z.base64(),
}).strict();
// shortcut: remove after alpha.4 rewrites legacy credentials. Keep all other keys strict.
const storedCredentialsSchema = z.preprocess(input => {
  if (!input || typeof input !== 'object' || Array.isArray(input) || !Object.hasOwn(input, 'srsCompiler')) return input;
  const copy = { ...input } as Record<string, unknown>;
  delete copy.srsCompiler;
  return copy;
}, privateCredentialsSchema.extend({
  github: privateCredentialsSchema.shape.github.unwrap().extend({
    pat: z.union([z.string().min(1), encryptedPatSchema]),
  }).optional(),
}));

function encodeBase64(bytes: Uint8Array): string {
  return btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''));
}

function decodeBase64(value: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(value), char => char.charCodeAt(0));
}

function patContext(workspaceId: string, github: Pick<NonNullable<PrivateCredentials['github']>, 'owner' | 'repo'>) {
  return encoder.encode(JSON.stringify([encryptionDomain, workspaceId, github.owner, github.repo]));
}

export class R2PrivateMetadataStore implements PrivateMetadataStore, RemoteStore {
  constructor(private readonly bucket: R2BucketPort, private readonly secret: string) {}

  async read(workspaceId: string, { allowUnreadableGithubPat = false } = {}): Promise<PrivateCredentialsRead | null> {
    const object = await this.bucket.get(r2ObjectKeys.privateCredentials(workspaceId));
    if (!object) return null;
    let document: unknown;
    try {
      document = JSON.parse(await object.text());
    } catch {
      throw new WorkspaceStorageCorruptError('Private credentials are not valid JSON');
    }
    const parsed = storedCredentialsSchema.safeParse(document);
    if (!parsed.success || parsed.data.workspaceId !== workspaceId) {
      throw new WorkspaceStorageCorruptError('Private credentials schema or workspace ID is invalid');
    }
    const { github, ...fields } = parsed.data;
    if (!github) return { credentials: fields, version: object.etag };
    const { pat } = github;
    if (typeof pat === 'string') return { credentials: { ...fields, github: { ...github, pat } }, version: object.etag };
    try {
      const iv = decodeBase64(pat.iv);
      if (iv.length !== 12) throw new Error('Invalid credential IV');
      const key = await this.credentialKey(workspaceId);
      const decrypted = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv, additionalData: patContext(workspaceId, github) },
        key, decodeBase64(pat.ciphertext),
      );
      const credentials = privateCredentialsSchema.parse({ ...fields, github: { ...github, pat: new TextDecoder().decode(decrypted) } });
      return { credentials, version: object.etag };
    } catch {
      if (allowUnreadableGithubPat) return { credentials: fields, version: object.etag };
      throw new WorkspaceStorageCorruptError('Stored GitHub credential could not be decrypted');
    }
  }

  async create(credentials: PrivateCredentials): Promise<string> {
    const parsed = privateCredentialsSchema.parse(credentials);
    const created = await this.bucket.put(
      r2ObjectKeys.privateCredentials(parsed.workspaceId),
      await this.serialize(parsed),
      { onlyIf: { etagDoesNotMatch: '*' }, httpMetadata: { contentType: 'application/json; charset=utf-8' } },
    );
    if (!created) throw new WorkspaceConflictError('missing', 'existing');
    return created.etag;
  }

  async update(credentials: PrivateCredentials, expectedVersion: string): Promise<string> {
    const parsed = privateCredentialsSchema.parse(credentials);
    const key = r2ObjectKeys.privateCredentials(parsed.workspaceId);
    const updated = await this.bucket.put(
      key,
      await this.serialize(parsed),
      { onlyIf: { etagMatches: expectedVersion }, httpMetadata: { contentType: 'application/json; charset=utf-8' } },
    );
    if (!updated) {
      const current = await this.bucket.get(key);
      throw new WorkspaceConflictError(expectedVersion, current?.etag ?? 'missing');
    }
    return updated.etag;
  }

  private async credentialKey(workspaceId: string, domain = encryptionDomain): Promise<CryptoKey> {
    const input = encoder.encode(this.secret);
    if (input.byteLength < 32) throw new Error('Credential encryption requires a Worker signing secret of at least 32 bytes');
    const material = await crypto.subtle.importKey('raw', input, 'HKDF', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: encoder.encode(workspaceId), info: encoder.encode(domain) },
      material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
    );
  }


  // Keep encrypted PAT and unrelated subscriptions opaque during partial updates.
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

  private async serialize(credentials: PrivateCredentials): Promise<string> {
    const { github, workspaceId } = credentials;
    if (!github) return canonicalJson(credentials);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await this.credentialKey(workspaceId);
    const ciphertext = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: patContext(workspaceId, github) }, key, encoder.encode(github.pat),
    );
    const pat = { version: 1, iv: encodeBase64(iv), ciphertext: encodeBase64(new Uint8Array(ciphertext)) };
    return canonicalJson({ ...credentials, github: { ...github, pat } });
  }
}
