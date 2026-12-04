import { describe, expect, it } from 'vitest';
import type { WorkspaceSnapshot } from '../../shared';
import { canonicalJson } from '../../worker/domain/revisions/canonical-json';
import { r2ObjectKeys } from '../../worker/infrastructure/r2/r2-object-keys';
import {
  R2RetentionService,
  RetentionHeadChangedError,
} from '../../worker/infrastructure/r2/r2-retention-service';
import { R2WorkspaceStore } from '../../worker/infrastructure/r2/r2-workspace-store';
import { InMemoryR2Bucket } from '../fakes/in-memory-r2-bucket';

const hash = 'a'.repeat(64);
const legacyArtifact = 'workspaces/workspace-1/artifacts/srs/legacy/example.srs';
const legacyJob = 'workspaces/workspace-1/jobs/legacy.json';

function snapshot(
  revisionId: string,
  previousRevisionId: string | null,
  createdAt: string,
  baseWorkspaceRevision?: string,
): WorkspaceSnapshot {
  return {
    schemaVersion: 3,
    workspaceId: 'workspace-1',
    revisionId,
    previousRevisionId,
    createdAt,
    settings: {
      owner: 'owner',
      repo: 'repo',
      userLogin: 'user',
      userAvatar: '',
      defaultBranch: 'main',
      authVersion: 1,
      tokenVersion: 1,
    },
    profiles: [],
    assets: { nodes: {}, templates: {}, rulesets: {} },
    builds: {},
    sync: baseWorkspaceRevision ? {
      status: 'synced',
      baseWorkspaceRevision,
      baseRemoteRevision: 'commit-base',
      baseContentHash: hash,
      baseRepository: 'owner/repo',
    } : { status: 'synced' },
  };
}

async function fixture(baseWorkspaceRevision?: string) {
  let currentTime = new Date('2026-07-01T00:00:00.000Z');
  const bucket = new InMemoryR2Bucket(() => new Date(currentTime));
  const workspaces = new R2WorkspaceStore(bucket);

  await workspaces.create({
    workspaceId: 'workspace-1',
    snapshot: snapshot(
      'revision-1',
      null,
      currentTime.toISOString(),
    ),
  });

  currentTime = new Date('2026-07-02T00:00:00.000Z');
  await workspaces.publish({
    workspaceId: 'workspace-1',
    expectedRevision: 'revision-1',
    snapshot: snapshot(
      'revision-2',
      'revision-1',
      currentTime.toISOString(),
    ),
  });

  currentTime = new Date('2026-07-03T00:00:00.000Z');
  await workspaces.publish({
    workspaceId: 'workspace-1',
    expectedRevision: 'revision-2',
    snapshot: snapshot(
      'revision-3',
      'revision-2',
      currentTime.toISOString(),
      baseWorkspaceRevision,
    ),
  });

  bucket.forcePut(legacyArtifact, 'legacy artifact');
  bucket.forcePut(legacyJob, '{}');
  const now = new Date('2026-07-10T00:00:00.000Z');
  const retention = new R2RetentionService(bucket, () => now);
  return { bucket, retention };
}

const policy = { revisionLimit: 1, orphanGraceSeconds: 86400 };

describe('R2RetentionService', () => {
  it('removes unreferenced revisions while leaving legacy SRS data alone', async () => {
    const { bucket, retention } = await fixture();

    await expect(retention.pruneWorkspace('workspace-1', policy)).resolves.toEqual({
      deletedRevisions: 1,
      dryRun: false,
    });
    expect(bucket.has(r2ObjectKeys.revision('workspace-1', 'revision-1'))).toBe(false);
    expect(bucket.has(r2ObjectKeys.revision('workspace-1', 'revision-2'))).toBe(true);
    expect(bucket.has(r2ObjectKeys.revision('workspace-1', 'revision-3'))).toBe(true);
    expect(bucket.has(legacyArtifact)).toBe(true);
    expect(bucket.has(legacyJob)).toBe(true);
  });

  it('protects the local sync-base revision', async () => {
    const { bucket, retention } = await fixture('revision-1');

    const report = await retention.pruneWorkspace('workspace-1', policy);

    expect(report.deletedRevisions).toBe(0);
    expect(bucket.has(r2ObjectKeys.revision('workspace-1', 'revision-1'))).toBe(true);
  });

  it('supports a dry run without deleting planned objects', async () => {
    const { bucket, retention } = await fixture();

    const report = await retention.pruneWorkspace('workspace-1', policy, true);

    expect(report).toMatchObject({ deletedRevisions: 1, dryRun: true });
    expect(bucket.has(r2ObjectKeys.revision('workspace-1', 'revision-1'))).toBe(true);
  });

  it('aborts all deletion when head changes during planning', async () => {
    const { bucket, retention } = await fixture();
    bucket.replaceOnFutureGet(r2ObjectKeys.head('workspace-1'), 2, canonicalJson({
      schemaVersion: 1,
      workspaceId: 'workspace-1',
      currentRevision: 'revision-race',
      previousRevision: 'revision-3',
      updatedAt: '2026-07-10T00:00:00.000Z',
      contentHash: hash,
    }));

    await expect(retention.pruneWorkspace('workspace-1', policy))
      .rejects.toBeInstanceOf(RetentionHeadChangedError);
    expect(bucket.has(r2ObjectKeys.revision('workspace-1', 'revision-1'))).toBe(true);
  });
});
