import { normalizeWorkspace, persistCurrentWorkspace, projectWorkspace } from '../../lib/workspace-metadata';
import type { R2Bucket, R2PutOptions } from '@cloudflare/workers-types';
import {
  workspaceHeadSchema,
  workspaceSnapshotSchema,
  type WorkspaceHeadDocument,
  type WorkspaceSnapshot,
} from '../../../shared';
import { WorkspaceConflictError } from '../../application/errors/workspace-conflict';
import type {
  CreateWorkspaceCommand,
  PublishWorkspaceCommand,
  PublishWorkspaceResult,
  WorkspaceRead,
  WorkspaceStore,
} from '../../application/ports/workspace-store';
import { canonicalJson, matchesCanonicalHash, sha256Hex } from '../../domain/revisions/canonical-json';
import { r2ObjectKeys } from './r2-object-keys';
import {
  WorkspaceAlreadyExistsError,
  WorkspaceNotFoundError,
  WorkspaceRevisionCollisionError,
  WorkspaceRevisionNotFoundError,
  WorkspaceStorageCorruptError,
} from './r2-workspace-errors';

type StoredSnapshot = import('zod').infer<typeof workspaceSnapshotSchema>;

export interface R2StoredObject {
  etag: string;
  size?: number;
  customMetadata?: Record<string, string>;
}

export interface R2BodyObject extends R2StoredObject {
  text(): Promise<string>;
  bytes(): Promise<Uint8Array>;
}

export interface R2BucketPort {
  get(key: string): Promise<R2BodyObject | null>;
  put(key: string, value: string | Uint8Array, options?: R2PutOptions): Promise<R2StoredObject | null>;
  delete(keys: string | string[]): Promise<void>;
  list(options?: { prefix?: string; limit?: number; cursor?: string; include?: ['customMetadata'] }): Promise<{
    objects: Array<{
      key: string;
      size: number;
      uploaded: Date;
      customMetadata?: Record<string, string>;
    }>;
    truncated?: boolean;
    cursor?: string;
  }>;
}

interface LoadedHead {
  document: WorkspaceHeadDocument;
  etag: string;
  tokenVersion?: number;
}

export interface WorkspaceRevisionSummary {
  revisionId: string;
  createdAt: string;
  contentHash: string;
  size: number;
}

export interface RestoreWorkspaceCommand {
  workspaceId: string;
  targetRevision: string;
  newRevision: string;
  expectedRevision: string;
  createdAt: string;
}

export class R2WorkspaceStore implements WorkspaceStore<WorkspaceSnapshot> {
  constructor(private readonly bucket: R2BucketPort) {}

  async create(command: CreateWorkspaceCommand<WorkspaceSnapshot>): Promise<PublishWorkspaceResult> {
    const snapshot = this.validateSnapshot(command.workspaceId, command.snapshot, null);
    const { body, hash } = await this.serializeSnapshot(snapshot);
    await this.putImmutableRevision(snapshot, body, hash);

    const head = this.createHead(snapshot, hash);
    const created = await this.bucket.put(
      r2ObjectKeys.head(command.workspaceId),
      canonicalJson(head),
      this.jsonPutOptions({ etagDoesNotMatch: '*' }, { tokenVersion: String(snapshot.settings.tokenVersion) }),
    );
    if (!created) throw new WorkspaceAlreadyExistsError(command.workspaceId);
    return { revision: snapshot.revisionId, previousRevision: null };
  }

  async read(workspaceId: string): Promise<WorkspaceRead<WorkspaceSnapshot>> {
    return this.readCurrent(await this.loadHead(workspaceId));
  }

  async readForSubscription(workspaceId: string, authorize: (tokenVersion: number) => Promise<boolean>) {
    const head = await this.loadHead(workspaceId);
    if (head.tokenVersion !== undefined && !(await authorize(head.tokenVersion))) return null;
    const workspace = await this.readCurrent(head);
    if (head.tokenVersion === undefined && !(await authorize(workspace.snapshot.settings.tokenVersion))) return null;
    return workspace;
  }

  private async readCurrent(head: LoadedHead): Promise<WorkspaceRead<WorkspaceSnapshot>> {
    const { workspaceId } = head.document;
    const snapshot = this.parseSnapshot(await this.loadRevisionDocument(workspaceId, head.document.currentRevision), workspaceId, head.document.currentRevision);
    if (!(await matchesCanonicalHash(snapshot, head.document.contentHash))) {
      throw new WorkspaceStorageCorruptError('Head content hash does not match current revision');
    }
    if (head.tokenVersion !== undefined && snapshot.settings.tokenVersion !== head.tokenVersion) {
      throw new WorkspaceStorageCorruptError('Head token version does not match current revision');
    }
    return { workspaceId, revision: snapshot.revisionId, headEtag: head.etag, snapshot: snapshot.schemaVersion === 3 ? normalizeWorkspace(snapshot) : projectWorkspace(snapshot) };
  }

  async readRevision(workspaceId: string, revisionId: string): Promise<WorkspaceSnapshot> {
    const raw = this.parseSnapshot(await this.loadRevisionDocument(workspaceId, revisionId), workspaceId, revisionId);
    return raw.schemaVersion === 3 ? raw : projectWorkspace(raw);
  }

  private async loadRevisionDocument(workspaceId: string, revisionId: string): Promise<unknown> {
    const object = await this.bucket.get(r2ObjectKeys.revision(workspaceId, revisionId));
    if (!object) throw new WorkspaceRevisionNotFoundError(workspaceId, revisionId);
    const source = await object.text();
    try {
      return JSON.parse(source);
    } catch {
      throw new WorkspaceStorageCorruptError('Revision is not valid JSON');
    }
  }

  async publish(command: PublishWorkspaceCommand<WorkspaceSnapshot>): Promise<PublishWorkspaceResult> {
    let etag = command.expectedHeadEtag;
    if (etag === undefined) {
      const head = await this.loadHead(command.workspaceId);
      if (head.document.currentRevision !== command.expectedRevision) {
        throw new WorkspaceConflictError(command.expectedRevision, head.document.currentRevision);
      }
      etag = head.etag;
    }

    const snapshot = this.validateSnapshot(command.workspaceId, command.snapshot, command.expectedRevision);
    const { body, hash } = await this.serializeSnapshot(snapshot);
    await this.putImmutableRevision(snapshot, body, hash);

    const nextHead = this.createHead(snapshot, hash);
    const updated = await this.bucket.put(
      r2ObjectKeys.head(command.workspaceId),
      canonicalJson(nextHead),
      this.jsonPutOptions({ etagMatches: etag }, { tokenVersion: String(snapshot.settings.tokenVersion) }),
    );
    if (!updated) {
      const latest = await this.loadHead(command.workspaceId);
      throw new WorkspaceConflictError(command.expectedRevision, latest.document.currentRevision);
    }

    return { revision: snapshot.revisionId, previousRevision: command.expectedRevision };
  }

  async listRevisions(workspaceId: string, limit = 30): Promise<WorkspaceRevisionSummary[]> {
    const boundedLimit = Math.min(Math.max(limit, 1), 100);
    const summaries: WorkspaceRevisionSummary[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.bucket.list({
        prefix: r2ObjectKeys.revisionPrefix(workspaceId), limit: 1000, cursor, include: ['customMetadata'],
      });
      for (const object of page.objects) {
        const metadata = object.customMetadata;
        if (!metadata?.revisionId || !metadata.createdAt || !metadata.contentHash) {
          throw new WorkspaceStorageCorruptError('Revision list metadata is incomplete');
        }
        summaries.push({ revisionId: metadata.revisionId, createdAt: metadata.createdAt, contentHash: metadata.contentHash, size: object.size });
      }
      if (page.truncated && !page.cursor) throw new WorkspaceStorageCorruptError('R2 revision list cursor is missing');
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return summaries.sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt)).slice(0, boundedLimit);
  }

  async restore(command: RestoreWorkspaceCommand): Promise<PublishWorkspaceResult> {
    const target = await this.readRevision(command.workspaceId, command.targetRevision);
    return this.publish({
      workspaceId: command.workspaceId,
      expectedRevision: command.expectedRevision,
      snapshot: {
        ...target,
        revisionId: command.newRevision,
        previousRevisionId: command.expectedRevision,
        createdAt: command.createdAt,
      },
    });
  }

  async recoverHead(workspaceId: string, revisionId: string): Promise<PublishWorkspaceResult> {
    if (await this.bucket.get(r2ObjectKeys.head(workspaceId))) {
      throw new WorkspaceAlreadyExistsError(workspaceId);
    }
    const snapshot = this.parseSnapshot(await this.loadRevisionDocument(workspaceId, revisionId), workspaceId, revisionId);
    const { hash } = await this.serializeSnapshot(snapshot);
    const recovered = await this.bucket.put(
      r2ObjectKeys.head(workspaceId),
      canonicalJson(this.createHead(snapshot, hash)),
      this.jsonPutOptions({ etagDoesNotMatch: '*' }, { tokenVersion: String(snapshot.settings.tokenVersion) }),
    );
    if (!recovered) throw new WorkspaceAlreadyExistsError(workspaceId);
    return { revision: revisionId, previousRevision: snapshot.previousRevisionId };
  }

  private async loadHead(workspaceId: string): Promise<LoadedHead> {
    const object = await this.bucket.get(r2ObjectKeys.head(workspaceId));
    if (!object) throw new WorkspaceNotFoundError(workspaceId);
    let source: unknown;
    try {
      source = JSON.parse(await object.text());
    } catch {
      throw new WorkspaceStorageCorruptError('Head is not valid JSON');
    }
    const parsed = workspaceHeadSchema.safeParse(source);
    if (!parsed.success || parsed.data.workspaceId !== workspaceId) {
      throw new WorkspaceStorageCorruptError('Head schema or workspace ID is invalid');
    }
    const encodedVersion = object.customMetadata?.tokenVersion;
    const tokenVersion = encodedVersion === undefined ? undefined : Number(encodedVersion);
    if (encodedVersion !== undefined && (!/^\d+$/.test(encodedVersion) || !Number.isSafeInteger(tokenVersion))) {
      throw new WorkspaceStorageCorruptError('Head token version is invalid');
    }
    return { document: parsed.data, etag: object.etag, tokenVersion };
  }

  private parseSnapshot(document: unknown, workspaceId: string, revisionId: string): StoredSnapshot {
    const parsed = workspaceSnapshotSchema.safeParse(document);
    if (!parsed.success || parsed.data.workspaceId !== workspaceId || parsed.data.revisionId !== revisionId) {
      throw new WorkspaceStorageCorruptError('Revision schema or identity is invalid');
    }
    return document as StoredSnapshot;
  }

  private validateSnapshot(
    workspaceId: string,
    source: WorkspaceSnapshot,
    previousRevisionId: string | null,
  ): StoredSnapshot {
    const persisted = persistCurrentWorkspace(source);
    if (persisted.workspaceId !== workspaceId || persisted.previousRevisionId !== previousRevisionId) {
      throw new WorkspaceStorageCorruptError('Snapshot schema, workspace ID, or revision chain is invalid');
    }
    return persisted;
  }

  private async serializeSnapshot(snapshot: StoredSnapshot): Promise<{ body: string; hash: string }> {
    // Persist the insertion order of asset JSON so generated configurations
    // retain the template's layout. Hashes remain canonical for CAS/integrity.
    const body = JSON.stringify(snapshot);
    return { body, hash: await sha256Hex(canonicalJson(snapshot)) };
  }

  private async putImmutableRevision(snapshot: StoredSnapshot, body: string, hash: string): Promise<void> {
    const created = await this.bucket.put(
      r2ObjectKeys.revision(snapshot.workspaceId, snapshot.revisionId),
      body,
      this.jsonPutOptions(
        { etagDoesNotMatch: '*' },
        {
          workspaceId: snapshot.workspaceId,
          revisionId: snapshot.revisionId,
          contentHash: hash,
          createdAt: snapshot.createdAt,
        },
      ),
    );
    if (!created) throw new WorkspaceRevisionCollisionError(snapshot.revisionId);
  }

  private createHead(snapshot: StoredSnapshot, contentHash: string): WorkspaceHeadDocument {
    return {
      schemaVersion: 1,
      workspaceId: snapshot.workspaceId,
      currentRevision: snapshot.revisionId,
      previousRevision: snapshot.previousRevisionId,
      updatedAt: snapshot.createdAt,
      contentHash,
    };
  }

  private jsonPutOptions(
    onlyIf: NonNullable<R2PutOptions['onlyIf']>,
    customMetadata?: Record<string, string>,
  ): R2PutOptions {
    return {
      onlyIf,
      httpMetadata: { contentType: 'application/json; charset=utf-8' },
      customMetadata,
    };
  }
}

export function createR2WorkspaceStore(bucket: R2Bucket): R2WorkspaceStore {
  return new R2WorkspaceStore(bucket);
}
