import { privateCredentialsSchema, type PrivateCredentials } from '../../../shared';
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
const encoder = new TextEncoder();
const encryptedPatSchema = z.object({
  version: z.literal(1),
  iv: z.base64(),
  ciphertext: z.base64(),
}).strict();
const storedCredentialsSchema = privateCredentialsSchema.extend({
  github: privateCredentialsSchema.shape.github.unwrap().extend({
    pat: z.union([z.string().min(1), encryptedPatSchema]),
  }).optional(),
});

function encodeBase64(bytes: Uint8Array): string {
  return btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''));
}

function decodeBase64(value: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(value), char => char.charCodeAt(0));
}

function patContext(workspaceId: string, github: Pick<NonNullable<PrivateCredentials['github']>, 'owner' | 'repo'>) {
  return encoder.encode(JSON.stringify([encryptionDomain, workspaceId, github.owner, github.repo]));
}

export class R2PrivateMetadataStore implements PrivateMetadataStore {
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
      const key = await this.patKey(workspaceId);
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

  private async patKey(workspaceId: string): Promise<CryptoKey> {
    const input = encoder.encode(this.secret);
    if (input.byteLength < 32) throw new Error('Credential encryption requires a Worker signing secret of at least 32 bytes');
    const material = await crypto.subtle.importKey('raw', input, 'HKDF', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: encoder.encode(workspaceId), info: encoder.encode(encryptionDomain) },
      material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
    );
  }

  private async serialize(credentials: PrivateCredentials): Promise<string> {
    const { github, workspaceId } = credentials;
    if (!github) return canonicalJson(credentials);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await this.patKey(workspaceId);
    const ciphertext = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: patContext(workspaceId, github) }, key, encoder.encode(github.pat),
    );
    const pat = { version: 1, iv: encodeBase64(iv), ciphertext: encodeBase64(new Uint8Array(ciphertext)) };
    return canonicalJson({ ...credentials, github: { ...github, pat } });
  }
}
