import { persistCurrentWorkspace, projectWorkspace } from '../../lib/workspace-metadata';
import type { R2PutOptions } from '@cloudflare/workers-types';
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
  UndoTarget,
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
  undo?: UndoTarget;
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
    return this.readCurrent(await this.readHead(workspaceId));
  }

  async readHead(workspaceId: string): Promise<LoadedHead> {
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
    const { undoRevision, undoAt } = object.customMetadata ?? {};
    let undo: UndoTarget | undefined;
    if (undoRevision !== undefined || undoAt !== undefined) {
      if (!undoRevision || !workspaceHeadSchema.shape.currentRevision.safeParse(undoRevision).success ||
          undoRevision === parsed.data.currentRevision || !undoAt || !workspaceHeadSchema.shape.updatedAt.safeParse(undoAt).success) {
        throw new WorkspaceStorageCorruptError('Invalid undo metadata');
      }
      undo = { undoRevision, undoAt };
    }
    return { document: parsed.data, etag: object.etag, tokenVersion, undo };
  }

  async authorizeSubscription(workspaceId: string, authorize: (tokenVersion: number) => Promise<boolean>): Promise<{
    workspaceId: string;
    revision: string;
    loadSnapshot: () => Promise<WorkspaceRead<WorkspaceSnapshot>>;
  } | null> {
    const head = await this.readHead(workspaceId);
    if (head.tokenVersion !== undefined) {
      if (!(await authorize(head.tokenVersion))) return null;
      return {
        workspaceId,
        revision: head.document.currentRevision,
        loadSnapshot: () => this.readCurrent(head),
      };
    }
    const workspace = await this.readCurrent(head);
    if (!(await authorize(workspace.snapshot.settings.tokenVersion))) return null;
    return {
      workspaceId,
      revision: workspace.revision,
      loadSnapshot: async () => workspace,
    };
  }

  async readForSubscription(workspaceId: string, authorize: (tokenVersion: number) => Promise<boolean>) {
    const authorized = await this.authorizeSubscription(workspaceId, authorize);
    return authorized ? authorized.loadSnapshot() : null;
  }

  async readCurrent(head: LoadedHead): Promise<WorkspaceRead<WorkspaceSnapshot>> {
    const { workspaceId } = head.document;
    const raw = await this.loadRevisionDocument(workspaceId, head.document.currentRevision, head.document.contentHash);
    const snapshot = this.parseSnapshot(raw, workspaceId, head.document.currentRevision);
    if (snapshot.previousRevisionId !== head.document.previousRevision) throw new WorkspaceStorageCorruptError('Invalid revision chain');
    if (head.tokenVersion !== undefined && snapshot.settings.tokenVersion !== head.tokenVersion) {
      throw new WorkspaceStorageCorruptError('Head token version does not match current revision');
    }
    return { workspaceId, revision: snapshot.revisionId, headEtag: head.etag, undo: head.undo, snapshot: projectWorkspace(snapshot) };
  }

  async readRevision(workspaceId: string, revisionId: string): Promise<WorkspaceSnapshot> {
    const raw = this.parseSnapshot(await this.loadRevisionDocument(workspaceId, revisionId), workspaceId, revisionId);
    return projectWorkspace(raw);
  }

  private async loadRevisionDocument(workspaceId: string, revisionId: string, expectedHash?: string): Promise<unknown> {
    const object = await this.bucket.get(r2ObjectKeys.revision(workspaceId, revisionId));
    if (!object) throw new WorkspaceRevisionNotFoundError(workspaceId, revisionId);
    const source = await object.text();
    let raw: unknown;
    try {
      raw = JSON.parse(source);
    } catch {
      throw new WorkspaceStorageCorruptError('Revision is not valid JSON');
    }
    if (!await matchesCanonicalHash(raw, expectedHash ?? object.customMetadata?.contentHash ?? '')) {
      throw new WorkspaceStorageCorruptError('Revision hash mismatch');
    }
    return raw;
  }

  async publish(command: PublishWorkspaceCommand<WorkspaceSnapshot>): Promise<PublishWorkspaceResult> {
    let etag = command.expectedHeadEtag;
    let undo = command.preserveUndo;
    if (etag === undefined) {
      const head = await this.readHead(command.workspaceId);
      if (head.document.currentRevision !== command.expectedRevision) {
        throw new WorkspaceConflictError(command.expectedRevision, head.document.currentRevision);
      }
      etag = head.etag;
      if (undo !== undefined) undo = head.undo ?? null;
    }

    const snapshot = this.validateSnapshot(command.workspaceId, command.snapshot, command.expectedRevision);
    const { body, hash } = await this.serializeSnapshot(snapshot);
    await this.putImmutableRevision(snapshot, body, hash);

    const nextHead = this.createHead(snapshot, hash);
    if (undo === undefined) undo = { undoRevision: command.expectedRevision, undoAt: snapshot.createdAt };
    let updated;
    try {
      updated = await this.bucket.put(
        r2ObjectKeys.head(command.workspaceId),
        canonicalJson(nextHead),
        this.jsonPutOptions({ etagMatches: etag }, { tokenVersion: String(snapshot.settings.tokenVersion), ...undo }),
      );
    } catch (error) {
      // A lost response can follow a successful conditional write.
      const committed = await this.readHead(command.workspaceId);
      if (committed.document.currentRevision !== snapshot.revisionId) throw error;
      return { revision: committed.document.currentRevision, previousRevision: command.expectedRevision };
    }
    if (!updated) {
      const latest = await this.readHead(command.workspaceId);
      throw new WorkspaceConflictError(command.expectedRevision, latest.document.currentRevision);
    }

    return { revision: snapshot.revisionId, previousRevision: command.expectedRevision };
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
      schemaVersion: 2,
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
