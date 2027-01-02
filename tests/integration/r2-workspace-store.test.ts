import { describe, expect, it, vi } from 'vitest';
import type { WorkspaceSnapshot } from '../../shared';
import { WorkspaceConflictError } from '../../worker/application/errors/workspace-conflict';
import { canonicalJson } from '../../worker/domain/revisions/canonical-json';
import { r2ObjectKeys } from '../../worker/infrastructure/r2/r2-object-keys';
import {
  WorkspaceAlreadyExistsError,
  WorkspaceStorageCorruptError,
} from '../../worker/infrastructure/r2/r2-workspace-errors';
import { R2WorkspaceStore } from '../../worker/infrastructure/r2/r2-workspace-store';
import { InMemoryR2Bucket } from '../fakes/in-memory-r2-bucket';

const now = '2026-07-14T12:00:00.000Z';

function snapshot(revisionId: string, previousRevisionId: string | null): WorkspaceSnapshot {
  return {
    schemaVersion: 6,
    workspaceId: 'workspace-1',
    revisionId,
    previousRevisionId,
    createdAt: now,
    settings: { tokenVersion: 1 },
    profiles: [],
    assets: { nodes: {}, templates: {} },
    metadata: { schemaVersion: 1, entities: {} },
  };
}

describe('R2WorkspaceStore', () => {
  it('creates immutable revision and head objects, then reads the workspace', async () => {
    const bucket = new InMemoryR2Bucket();
    const store = new R2WorkspaceStore(bucket);

    await expect(store.create({ workspaceId: 'workspace-1', snapshot: snapshot('revision-1', null) }))
      .resolves.toEqual({ revision: 'revision-1', previousRevision: null });

    expect(bucket.has(r2ObjectKeys.revision('workspace-1', 'revision-1'))).toBe(true);
    expect(bucket.has(r2ObjectKeys.head('workspace-1'))).toBe(true);
    await expect(store.read('workspace-1')).resolves.toMatchObject({
      workspaceId: 'workspace-1',
      revision: 'revision-1',
      snapshot: { revisionId: 'revision-1' },
    });
  });

  it('rejects invalid head identity before reading backup status', async () => {
    const bucket = new InMemoryR2Bucket();
    const store = new R2WorkspaceStore(bucket);
    await store.create({ workspaceId: 'workspace-1', snapshot: snapshot('r1', null) });
    const key = r2ObjectKeys.head('workspace-1');
    const head = JSON.parse(await (await bucket.get(key))!.text());
    bucket.forcePut(key, JSON.stringify({ ...head, workspaceId: 'other' }));
    await expect(store.readHead('workspace-1')).rejects.toBeInstanceOf(WorkspaceStorageCorruptError);
  });

  it('persists snapshot asset key order while hashing canonically', async () => {
    const bucket = new InMemoryR2Bucket();
    const store = new R2WorkspaceStore(bucket);
    const ordered = snapshot('revision-ordered', null);
    ordered.assets.templates.default = {
      path: 'sing-sub/templates/default.json',
      content: {
        experimental: { cache_file: 'cache.db' },
        log: { level: 'info' },
        inbounds: [],
        outbounds: [],
      },
    };

    await store.create({ workspaceId: 'workspace-1', snapshot: ordered });
    const stored = await bucket.get(r2ObjectKeys.revision('workspace-1', 'revision-ordered'));
    expect(stored).not.toBeNull();
    const raw = JSON.parse(await stored!.text());
    expect(Object.keys(raw.assets.templates.default.content)).toEqual([
      'experimental', 'log', 'inbounds', 'outbounds',
    ]);
    await expect(store.read('workspace-1')).resolves.toMatchObject({
      snapshot: { assets: { templates: { default: { content: { experimental: { cache_file: 'cache.db' } } } } } },
    });
  });

  it('keeps validated profile field order when publishing and reading a revision', async () => {
    const bucket = new InMemoryR2Bucket();
    const store = new R2WorkspaceStore(bucket);
    const ordered = snapshot('revision-profile-order', null);
    ordered.profiles = [{
      order: 0,
      inboundRules: [],
      rules: [],
      nodesPaths: [],
      templateUrl: '',
      name: 'default',
    }];

    await store.create({ workspaceId: 'workspace-1', snapshot: ordered });
    const stored = await bucket.get(r2ObjectKeys.revision('workspace-1', 'revision-profile-order'));
    const raw = JSON.parse(await stored!.text());
    expect(Object.keys(raw.profiles[0])).toEqual([
      'inboundRules', 'rules', 'nodesPaths', 'templateUrl', 'name',
    ]);
    const read = await store.read('workspace-1');
    expect(Object.keys(read.snapshot.profiles[0])).toEqual([
      'inboundRules', 'rules', 'nodesPaths', 'templateUrl', 'name', 'order',
    ]);
  });

  it('does not replace an existing workspace head', async () => {
    const bucket = new InMemoryR2Bucket();
    const store = new R2WorkspaceStore(bucket);
    await store.create({ workspaceId: 'workspace-1', snapshot: snapshot('revision-1', null) });

    await expect(store.create({ workspaceId: 'workspace-1', snapshot: snapshot('revision-2', null) }))
      .rejects.toBeInstanceOf(WorkspaceAlreadyExistsError);
    expect(bucket.has(r2ObjectKeys.revision('workspace-1', 'revision-2'))).toBe(true);
    await expect(store.read('workspace-1')).resolves.toMatchObject({ revision: 'revision-1' });
  });

  it('publishes a new revision through an expected-head ETag update', async () => {
    const bucket = new InMemoryR2Bucket();
    const store = new R2WorkspaceStore(bucket);
    await store.create({ workspaceId: 'workspace-1', snapshot: snapshot('revision-1', null) });

    await expect(store.publish({
      workspaceId: 'workspace-1',
      expectedRevision: 'revision-1',
      snapshot: snapshot('revision-2', 'revision-1'),
    })).resolves.toEqual({ revision: 'revision-2', previousRevision: 'revision-1' });
    await expect(store.readRevision('workspace-1', 'revision-1')).resolves.toMatchObject({ revisionId: 'revision-1' });
    await expect(store.read('workspace-1')).resolves.toMatchObject({ revision: 'revision-2' });
  });

  it('rejects a stale expected revision before writing another revision', async () => {
    const bucket = new InMemoryR2Bucket();
    const store = new R2WorkspaceStore(bucket);
    await store.create({ workspaceId: 'workspace-1', snapshot: snapshot('revision-1', null) });
    await store.publish({
      workspaceId: 'workspace-1',
      expectedRevision: 'revision-1',
      snapshot: snapshot('revision-2', 'revision-1'),
    });

    const error = await store.publish({
      workspaceId: 'workspace-1',
      expectedRevision: 'revision-1',
      snapshot: snapshot('revision-3', 'revision-1'),
    }).catch(value => value);
    expect(error).toBeInstanceOf(WorkspaceConflictError);
    expect(error).toMatchObject({ expectedRevision: 'revision-1', actualRevision: 'revision-2' });
    expect(bucket.has(r2ObjectKeys.revision('workspace-1', 'revision-3'))).toBe(false);
  });

  it('rejects a missing token version before loading a revision', async () => {
    const bucket = new InMemoryR2Bucket();
    const store = new R2WorkspaceStore(bucket);
    await store.create({ workspaceId: 'workspace-1', snapshot: snapshot('revision-1', null) });
    const key = r2ObjectKeys.head('workspace-1');
    bucket.forcePut(key, await (await bucket.get(key))!.text());
    const read = vi.spyOn(bucket, 'get');
    await expect(store.authorizeSubscription('workspace-1', async () => true)).rejects.toBeInstanceOf(WorkspaceStorageCorruptError);
    expect(read.mock.calls).toEqual([[key]]);
  });

  it('leaves a written revision invisible when the head changes concurrently', async () => {
    const bucket = new InMemoryR2Bucket();
    const store = new R2WorkspaceStore(bucket);
    await store.create({ workspaceId: 'workspace-1', snapshot: snapshot('revision-1', null) });
    bucket.raceNextConditionalPut(r2ObjectKeys.head('workspace-1'), canonicalJson({
      schemaVersion: 2,
      workspaceId: 'workspace-1',
      currentRevision: 'revision-race',
      previousRevision: 'revision-1',
      updatedAt: now,
      contentHash: 'b'.repeat(64),
    }));

    const error = await store.publish({
      workspaceId: 'workspace-1',
      expectedRevision: 'revision-1',
      snapshot: snapshot('revision-2', 'revision-1'),
    }).catch(value => value);

    expect(error).toMatchObject({ expectedRevision: 'revision-1', actualRevision: 'revision-race' });
    expect(bucket.has(r2ObjectKeys.revision('workspace-1', 'revision-2'))).toBe(true);
  });

  it('detects revision corruption against the head content hash', async () => {
    const bucket = new InMemoryR2Bucket();
    const store = new R2WorkspaceStore(bucket);
    await store.create({ workspaceId: 'workspace-1', snapshot: snapshot('revision-1', null) });
    const changed = snapshot('revision-1', null);
    changed.settings.tokenVersion += 1;
    bucket.forcePut(r2ObjectKeys.revision('workspace-1', 'revision-1'), canonicalJson(changed));

    await expect(store.read('workspace-1')).rejects.toBeInstanceOf(WorkspaceStorageCorruptError);
  });


});

it('rejects legacy current snapshots without writing or migrating data', async () => {
  const bucket = new InMemoryR2Bucket();
  const store = new R2WorkspaceStore(bucket);
  await store.create({ workspaceId: 'workspace-1', snapshot: snapshot('legacy', null) });
  bucket.forcePut(r2ObjectKeys.revision('workspace-1', 'legacy'), JSON.stringify({ ...snapshot('legacy', null), schemaVersion: 2, assets: { nodes: {}, templates: {}, adapters: {} } }));
  const put = vi.spyOn(bucket, 'put');
  await expect(store.read('workspace-1')).rejects.toBeInstanceOf(WorkspaceStorageCorruptError);
  await expect(store.readRevision('workspace-1', 'legacy')).rejects.toBeInstanceOf(WorkspaceStorageCorruptError);
  expect(put).not.toHaveBeenCalled();
});

it('rejects legacy schemaVersion 1 heads without writing or migrating data', async () => {
  const bucket = new InMemoryR2Bucket();
  const store = new R2WorkspaceStore(bucket);
  await store.create({ workspaceId: 'workspace-1', snapshot: snapshot('rev-v5', null) });
  const key = r2ObjectKeys.head('workspace-1');
  const head = JSON.parse(await (await bucket.get(key))!.text());
  bucket.forcePut(key, JSON.stringify({ ...head, schemaVersion: 1 }));
  const put = vi.spyOn(bucket, 'put');
  await expect(store.read('workspace-1')).rejects.toBeInstanceOf(WorkspaceStorageCorruptError);
  expect(put).not.toHaveBeenCalled();
});
