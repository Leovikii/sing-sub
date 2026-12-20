import { describe, expect, it, vi } from 'vitest';
import type { WorkspaceSnapshot } from '../../shared';
import { canonicalJson } from '../../worker/domain/revisions/canonical-json';
import { r2ObjectKeys } from '../../worker/infrastructure/r2/r2-object-keys';
import {
  R2RetentionService,
  RetentionHeadChangedError,
} from '../../worker/infrastructure/r2/r2-retention-service';
import { R2WorkspaceStore } from '../../worker/infrastructure/r2/r2-workspace-store';
import { InMemoryR2Bucket } from '../fakes/in-memory-r2-bucket';
import worker from '../../worker/index';
import type { Env } from '../../worker/types';

const hash = 'a'.repeat(64);
const legacyArtifact = 'workspaces/workspace-1/artifacts/srs/legacy/example.srs';
const legacyJob = 'workspaces/workspace-1/jobs/legacy.json';

function snapshot(
  revisionId: string,
  previousRevisionId: string | null,
  createdAt: string,
): WorkspaceSnapshot {
  return {
    schemaVersion: 6,
    workspaceId: 'workspace-1',
    revisionId,
    previousRevisionId,
    createdAt,
    settings: {
      tokenVersion: 1,
    },
    profiles: [],
    assets: { nodes: {}, templates: {} },
    metadata: { schemaVersion: 1, entities: {} },
  };
}

async function fixture() {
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
    ),
  });

  bucket.forcePut(legacyArtifact, 'legacy artifact');
  bucket.forcePut(legacyJob, '{}');
  const now = new Date('2026-07-10T00:00:00.000Z');
  const retention = new R2RetentionService(bucket, () => now);
  return { bucket, retention };
}

it('runs retention and reports storage usage from the scheduled Worker entry point', async () => {
  const workspaceId = 'primary';
  const oldest = '2026-07-01T00:00:00.000Z';
  const createdAt = '2026-07-02T00:00:00.000Z';
  const bucket = new InMemoryR2Bucket(() => new Date(oldest));
  const workspaces = new R2WorkspaceStore(bucket);
  await workspaces.create({ workspaceId, snapshot: { ...snapshot('current', null, createdAt), workspaceId } });
  const expired = r2ObjectKeys.revision(workspaceId, 'expired');
  await bucket.put(expired, '{}', { customMetadata: { revisionId: 'expired', createdAt: oldest } });
  for (let index = 0; index < 31; index += 1) {
    const revisionId = `unreferenced-${index}`;
    await bucket.put(r2ObjectKeys.revision(workspaceId, revisionId), '{}', { customMetadata: { revisionId, createdAt } });
  }
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  try {
    await worker.scheduled({ cron: '17 3 * * *' } as ScheduledController, {
      WORKSPACE_BUCKET: bucket, SUBSCRIPTION_SIGNING_SECRET: 'test-only-secret-at-least-32-bytes', R2_WARNING_BYTES: '1',
    } as unknown as Env);
    expect(await bucket.get(expired)).toBeNull();
    expect((await workspaces.read(workspaceId)).snapshot.revisionId).toBe('current');
    expect(log).toHaveBeenCalledWith(JSON.stringify({ operation: 'workspace.retention', revisionsDeleted: 32 }));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"operation":"workspace.storage","level":"warning"'));
  } finally {
    log.mockRestore();
    warn.mockRestore();
  }
});

it('still runs retention and capacity checks after a scheduled refresh failure', async () => {
  const bucket = new InMemoryR2Bucket();
  const read = vi.spyOn(R2WorkspaceStore.prototype, 'read').mockRejectedValueOnce(new Error('read failed'));
  const prune = vi.spyOn(R2RetentionService.prototype, 'pruneWorkspace');
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  try {
    await bucket.put('workspaces/primary/fixture', 'data');
    await expect(worker.scheduled({ cron: '17 3 * * *' } as ScheduledController, {
      WORKSPACE_BUCKET: bucket, SUBSCRIPTION_SIGNING_SECRET: 'test-only-secret-at-least-32-bytes', R2_WARNING_BYTES: '1',
    } as unknown as Env)).rejects.toThrow('Scheduled subscription refresh failed');
    expect(read.mock.invocationCallOrder[0]).toBeLessThan(prune.mock.invocationCallOrder[0]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"operation":"workspace.storage"'));
  } finally {
    read.mockRestore();
    prune.mockRestore();
    warn.mockRestore();
  }
});

it('lists beyond the first page and deletes old candidates in batches of at most 1,000', async () => {
  const { bucket, retention } = await fixture();
  for (let index = 0; index < 1002; index += 1) {
    const revisionId = `old-${index}`;
    await bucket.put(r2ObjectKeys.revision('workspace-1', revisionId), '{}', {
      customMetadata: { revisionId, createdAt: '2026-07-01T00:00:00.000Z', contentHash: hash },
    });
  }
  await bucket.put(r2ObjectKeys.revision('workspace-1', 'latest'), '{}', {
    customMetadata: { revisionId: 'latest', createdAt: '2026-07-05T00:00:00.000Z', contentHash: hash },
  });
  const remove = vi.spyOn(bucket, 'delete');
  await expect(retention.pruneWorkspace('workspace-1')).resolves.toMatchObject({
    deletedRevisions: 1004,
  });
  expect(remove.mock.calls.map(([keys]) => keys.length)).toEqual([1000, 4]);
  expect(bucket.has(r2ObjectKeys.revision('workspace-1', 'latest'))).toBe(false);
  expect(bucket.has(r2ObjectKeys.revision('workspace-1', 'revision-2'))).toBe(true);
});

describe('R2RetentionService', () => {
  it('removes unreferenced revisions while leaving legacy SRS data alone', async () => {
    const { bucket, retention } = await fixture();

    await expect(retention.pruneWorkspace('workspace-1')).resolves.toEqual({
      deletedRevisions: 1,
      dryRun: false,
    });
    expect(bucket.has(r2ObjectKeys.revision('workspace-1', 'revision-1'))).toBe(false);
    expect(bucket.has(r2ObjectKeys.revision('workspace-1', 'revision-2'))).toBe(true);
    expect(bucket.has(r2ObjectKeys.revision('workspace-1', 'revision-3'))).toBe(true);
    expect(bucket.has(legacyArtifact)).toBe(true);
    expect(bucket.has(legacyJob)).toBe(true);
  });

  it('keeps the undo target instead of a background predecessor, with the full grace period', async () => {
    const { bucket, retention } = await fixture();
    const store = new R2WorkspaceStore(bucket);
    const current = await store.read('workspace-1');
    await store.publish({ workspaceId: 'workspace-1', expectedRevision: current.revision,
      preserveUndo: current.undo, snapshot: snapshot('refresh', current.revision, '2026-07-03T01:00:00.000Z') });
    const early = new R2RetentionService(bucket, () => new Date('2026-07-03T23:59:59.999Z'));
    expect((await early.pruneWorkspace('workspace-1', true)).deletedRevisions).toBe(1);
    const boundary = new R2RetentionService(bucket, () => new Date('2026-07-04T00:00:00.000Z'));
    expect((await boundary.pruneWorkspace('workspace-1', true)).deletedRevisions).toBe(2);
    expect((await retention.pruneWorkspace('workspace-1')).deletedRevisions).toBe(2);
    expect((await store.read('workspace-1')).undo?.undoRevision).toBe('revision-2');
    expect(await store.readRevision('workspace-1', 'revision-2')).toMatchObject({ revisionId: 'revision-2' });
    expect(bucket.has(r2ObjectKeys.revision('workspace-1', 'revision-3'))).toBe(false);
  });

  it('upgrades a head without undo metadata and matches dry-run candidates', async () => {
    const { bucket, retention } = await fixture();
    const key = r2ObjectKeys.head('workspace-1');
    const head = (await bucket.get(key))!;
    await bucket.put(key, await head.text(), { customMetadata: { tokenVersion: '1' } });
    expect((await retention.pruneWorkspace('workspace-1', true)).deletedRevisions).toBe(2);
    expect((await retention.pruneWorkspace('workspace-1')).deletedRevisions).toBe(2);
    expect((await new R2WorkspaceStore(bucket).read('workspace-1')).revision).toBe('revision-3');
  });

  it.each(['missing', 'corrupt', 'metadata', 'migrating'])('stops before deletion on %s protected data', async problem => {
    const { bucket, retention } = await fixture();
    const target = r2ObjectKeys.revision('workspace-1', 'revision-2');
    const key = r2ObjectKeys.head('workspace-1');
    if (problem === 'missing') bucket.forceDelete(target);
    else if (problem === 'corrupt') bucket.forcePut(target, await (await bucket.get(target))!.text());
    else await bucket.put(key, await (await bucket.get(key))!.text(), {
      customMetadata: problem === 'metadata' ? { undoAt: 'invalid' } : { migrating: 'v5' },
    });
    await expect(retention.pruneWorkspace('workspace-1')).rejects.toThrow();
    expect(bucket.has(r2ObjectKeys.revision('workspace-1', 'revision-1'))).toBe(true);
  });

  it('supports a dry run without deleting planned objects', async () => {
    const { bucket, retention } = await fixture();

    const report = await retention.pruneWorkspace('workspace-1', true);

    expect(report).toMatchObject({ deletedRevisions: 1, dryRun: true });
    expect(bucket.has(r2ObjectKeys.revision('workspace-1', 'revision-1'))).toBe(true);
  });

  it('aborts all deletion when head changes during planning', async () => {
    const { bucket, retention } = await fixture();
    bucket.replaceOnFutureGet(r2ObjectKeys.head('workspace-1'), 2, canonicalJson({
      schemaVersion: 2,
      workspaceId: 'workspace-1',
      currentRevision: 'revision-race',
      previousRevision: 'revision-3',
      updatedAt: '2026-07-10T00:00:00.000Z',
      contentHash: hash,
    }));

    await expect(retention.pruneWorkspace('workspace-1'))
      .rejects.toBeInstanceOf(RetentionHeadChangedError);
    expect(bucket.has(r2ObjectKeys.revision('workspace-1', 'revision-1'))).toBe(true);
  });
});
