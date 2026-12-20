import { r2ObjectKeys } from './r2-object-keys';
import { WorkspaceStorageCorruptError } from './r2-workspace-errors';
import { R2WorkspaceStore, type R2BucketPort } from './r2-workspace-store';

const GRACE_MS = 24 * 60 * 60 * 1000;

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

export class R2RetentionService {
  constructor(
    private readonly bucket: R2BucketPort,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async pruneWorkspace(workspaceId: string, dryRun = false): Promise<R2RetentionReport> {
    const cutoff = this.now().getTime() - GRACE_MS;
    const store = new R2WorkspaceStore(this.bucket);
    const { revision, headEtag, undo } = await store.read(workspaceId);
    if (undo) await store.readRevision(workspaceId, undo.undoRevision);

    const prefix = r2ObjectKeys.revisionPrefix(workspaceId);
    const revisionDeletes: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.bucket.list({ prefix, limit: 1000, cursor, include: ['customMetadata'] });
      for (const object of page.objects) {
        const id = object.customMetadata?.revisionId;
        if (!id || object.key !== r2ObjectKeys.revision(workspaceId, id)) {
          throw new WorkspaceStorageCorruptError('Revision retention metadata is invalid');
        }
        if (id !== revision && id !== undo?.undoRevision && object.uploaded.getTime() <= cutoff) {
          revisionDeletes.push(object.key);
        }
      }
      if (page.truncated && !page.cursor) throw new WorkspaceStorageCorruptError('R2 list cursor is missing');
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);

    const checkHead = async () => {
      const latest = await this.bucket.get(r2ObjectKeys.head(workspaceId));
      if (!latest || latest.etag !== headEtag) throw new RetentionHeadChangedError();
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
}
