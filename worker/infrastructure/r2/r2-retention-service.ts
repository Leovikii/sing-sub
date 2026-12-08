import { workspaceHeadSchema, workspaceSnapshotSchema } from '../../../shared';
import { r2ObjectKeys } from './r2-object-keys';
import { WorkspaceNotFoundError, WorkspaceStorageCorruptError } from './r2-workspace-errors';
import type { R2BucketPort } from './r2-workspace-store';
import { matchesCanonicalHash } from '../../domain/revisions/canonical-json';

const DEFAULT_ORPHAN_GRACE_SECONDS = 86400;

export interface R2RetentionPolicy {
  revisionLimit: number;
  orphanGraceSeconds?: number;
}

export interface R2RetentionReport {
  deletedRevisions: number;
  dryRun: boolean;
}

export class RetentionHeadChangedError extends Error {
  constructor() {
    super('Workspace head changed during retention');
    this.name = 'RetentionHeadChangedError';
  }
}

interface ListedObject {
  key: string;
  size: number;
  uploaded: Date;
  customMetadata?: Record<string, string>;
}

export class R2RetentionService {
  constructor(
    private readonly bucket: R2BucketPort,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async pruneWorkspace(
    workspaceId: string,
    policy: R2RetentionPolicy,
    dryRun = false,
  ): Promise<R2RetentionReport> {
    this.validatePolicy(policy);
    const graceSeconds = policy.orphanGraceSeconds ?? DEFAULT_ORPHAN_GRACE_SECONDS;
    const cutoff = this.now().getTime() - graceSeconds * 1000;
    const initialHead = await this.readHead(workspaceId);
    const current = await this.readSnapshot(workspaceId, initialHead.document.currentRevision);
    if (!(await matchesCanonicalHash(current, initialHead.document.contentHash))) {
      throw new WorkspaceStorageCorruptError('Retention head content hash does not match its revision');
    }
    const revisionObjects = await this.listAll(r2ObjectKeys.revisionPrefix(workspaceId));
    const revisionDeletes = this.planRevisionDeletes(initialHead.document, current.sync.baseWorkspaceRevision, revisionObjects, policy, cutoff);
    const checkHead = async () => {
      const latestHead = await this.readHead(workspaceId);
      if (latestHead.etag !== initialHead.etag) throw new RetentionHeadChangedError();
    };
    if (dryRun || revisionDeletes.length === 0) await checkHead();
    else for (let offset = 0; offset < revisionDeletes.length; offset += 1000) {
      await checkHead();
      await this.bucket.delete(revisionDeletes.slice(offset, offset + 1000));
    }

    return {
      deletedRevisions: revisionDeletes.length,
      dryRun,
    };
  }

  private planRevisionDeletes(
    head: { currentRevision: string; previousRevision: string | null },
    baseWorkspaceRevision: string | undefined,
    objects: ListedObject[],
    policy: R2RetentionPolicy,
    cutoff: number,
  ): string[] {
    const ordered = [...objects].sort((left, right) => {
      const leftCreated = left.customMetadata?.createdAt || left.uploaded.toISOString();
      const rightCreated = right.customMetadata?.createdAt || right.uploaded.toISOString();
      return rightCreated.localeCompare(leftCreated);
    });
    const protectedRevisions = new Set([
      head.currentRevision,
      ...(head.previousRevision ? [head.previousRevision] : []),
      ...(baseWorkspaceRevision ? [baseWorkspaceRevision] : []),
      ...ordered.slice(0, policy.revisionLimit).map(object => object.customMetadata?.revisionId).filter(Boolean) as string[],
    ]);

    return ordered.filter(object => {
      const revisionId = object.customMetadata?.revisionId;
      if (!revisionId) throw new WorkspaceStorageCorruptError('Revision retention metadata is incomplete');
      return !protectedRevisions.has(revisionId) && object.uploaded.getTime() <= cutoff;
    }).map(object => object.key);
  }

  private async readHead(workspaceId: string) {
    const object = await this.bucket.get(r2ObjectKeys.head(workspaceId));
    if (!object) throw new WorkspaceNotFoundError(workspaceId);
    let json: unknown;
    try {
      json = JSON.parse(await object.text());
    } catch {
      throw new WorkspaceStorageCorruptError('Workspace head is invalid during retention');
    }
    const parsed = workspaceHeadSchema.safeParse(json);
    if (!parsed.success || parsed.data.workspaceId !== workspaceId) {
      throw new WorkspaceStorageCorruptError('Workspace head schema is invalid during retention');
    }
    return { document: parsed.data, etag: object.etag };
  }

  private async readSnapshot(workspaceId: string, revisionId: string) {
    const object = await this.bucket.get(r2ObjectKeys.revision(workspaceId, revisionId));
    if (!object) throw new WorkspaceStorageCorruptError('Protected workspace revision is missing');
    let json: unknown;
    try {
      json = JSON.parse(await object.text());
    } catch {
      throw new WorkspaceStorageCorruptError('Protected workspace revision is invalid JSON');
    }
    const parsed = workspaceSnapshotSchema.safeParse(json);
    if (!parsed.success || parsed.data.workspaceId !== workspaceId || parsed.data.revisionId !== revisionId) {
      throw new WorkspaceStorageCorruptError('Protected workspace revision schema is invalid');
    }
    return json as typeof parsed.data;
  }

  private async listAll(prefix: string): Promise<ListedObject[]> {
    const objects: ListedObject[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.bucket.list({ prefix, limit: 1000, cursor, include: ['customMetadata'] });
      objects.push(...page.objects);
      if (page.truncated && !page.cursor) throw new WorkspaceStorageCorruptError('R2 list cursor is missing');
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return objects;
  }

  private validatePolicy(policy: R2RetentionPolicy): void {
    const grace = policy.orphanGraceSeconds ?? DEFAULT_ORPHAN_GRACE_SECONDS;
    if (!Number.isInteger(policy.revisionLimit) || policy.revisionLimit < 1 ||
        !Number.isInteger(grace) || grace < DEFAULT_ORPHAN_GRACE_SECONDS) {
      throw new Error('Invalid R2 retention policy');
    }
  }
}
