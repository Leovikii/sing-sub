import { describe, expect, it, vi } from 'vitest';
import { metadataSnapshot } from '../fakes/metadata-fixture';
import { R2WorkspaceStore } from '../../worker/infrastructure/r2/r2-workspace-store';
import { InMemoryR2Bucket } from '../fakes/in-memory-r2-bucket';
import { saveMetadata } from '../../worker/application/commands/save-metadata';
import { saveAsset, deleteAsset } from '../../worker/application/commands/assets/mutate-asset';
import { saveProfiles } from '../../worker/application/commands/profiles/save-profiles';

const now = '2026-10-16T12:00:00.000Z';
describe('metadata atomic commands', () => {
  it('sorts only the requested kind, keeps times/body and rejects stale/incomplete commands', async () => {
    const bucket = new InMemoryR2Bucket(); const store = new R2WorkspaceStore(bucket); const source = metadataSnapshot();
    await store.create({ workspaceId: 'primary', snapshot: source });
    const before = await store.read('primary'); const path = 'sing-sub/templates/base.json';
    await saveMetadata(store, { workspaceId: 'primary', revisionId: 'r2', createdAt: now, expectedRevision: 'r1', operation: 'order', kind: 'templates', paths: [path] });
    const after = (await store.read('primary')).snapshot;
    expect(after.metadata!.entities[path]).toEqual({ ...before.snapshot.metadata!.entities[path], order: 0 });
    expect(after.assets).toEqual(before.snapshot.assets);
    await expect(saveMetadata(store, { workspaceId: 'primary', revisionId: 'r3', createdAt: now, expectedRevision: 'r1', operation: 'order', kind: 'templates', paths: [path] })).rejects.toMatchObject({ actualRevision: 'r2' });
    await expect(saveMetadata(store, { workspaceId: 'primary', revisionId: 'r3', createdAt: now, expectedRevision: 'r2', operation: 'order', kind: 'templates', paths: [] })).rejects.toThrow('every entity');
  });
  it('owns profile timestamps, preserves them for order/no-op saves and carries metadata across renames/deletes', async () => {
    const store = new R2WorkspaceStore(new InMemoryR2Bucket()); await store.create({ workspaceId: 'primary', snapshot: metadataSnapshot() });
    const profile = (await store.read('primary')).snapshot.profiles[0];
    const reordered = await saveProfiles(store, { workspaceId: 'primary', revisionId: 'r2', expectedRevision: 'r1', createdAt: now, state: { profiles: [{ ...profile, order: 0, updated_at: Date.now(), created_at: Date.now() }] } });
    expect(reordered.state.profiles[0].updated_at).toBe(profile.updated_at); expect(reordered.state.profiles[0].created_at).toBe(profile.created_at);
    const renamed = await saveProfiles(store, { workspaceId: 'primary', revisionId: 'r3', expectedRevision: 'r2', createdAt: now, state: { profiles: [{ ...profile, name: 'renamed' }] }, profileName: 'renamed', oldProfileName: 'home' });
    expect(renamed.state.profiles[0].created_at).toBe(profile.created_at); expect(renamed.state.profiles[0].updated_at).toBe(Date.parse(now));
    const snapshot = (await store.read('primary')).snapshot;
    expect(snapshot.metadata!.entities['sing-sub/configs/home.json']).toBeUndefined();
    expect(snapshot.metadata!.entities['sing-sub/templates/base.json'].note).toBe('private-root');
  });
  it('saves body and metadata once, keeps no-op time, and moves/removes the record atomically', async () => {
    const bucket = new InMemoryR2Bucket(); const store = new R2WorkspaceStore(bucket);
    const source = metadataSnapshot();
    source.profiles[0].templateUrl = 'sing-sub/templates/base.json';
    await store.create({ workspaceId: 'primary', snapshot: source });
    const asset = (await store.read('primary')).snapshot.assets.templates.base;
    const put = vi.spyOn(bucket, 'put');
    await saveAsset(store, { workspaceId: 'primary', revisionId: 'r2', expectedRevision: 'r1', createdAt: now, path: asset.path, asset, metadata: { note: 'private-root' } });
    expect(put).toHaveBeenCalledTimes(2);
    expect((await store.read('primary')).snapshot.assets.templates.base.updatedAt).toBe(asset.updatedAt);
    await saveAsset(store, { workspaceId: 'primary', revisionId: 'r3', expectedRevision: 'r2', createdAt: now, path: 'sing-sub/templates/new.json', oldPath: asset.path, asset: { path: 'sing-sub/templates/new.json', content: asset.content }, metadata: { note: 'new-note' } });
    const moved = (await store.read('primary')).snapshot;
    expect(moved.metadata!.entities[asset.path]).toBeUndefined();
    expect(moved.metadata!.entities['sing-sub/templates/new.json'].note).toBe('new-note');
    expect(moved.assets.templates.new.updatedAt).toBe(now);
    expect(moved.profiles[0].templateUrl).toBe('sing-sub/templates/new.json');
    await deleteAsset(store, { workspaceId: 'primary', revisionId: 'r4', expectedRevision: 'r3', createdAt: now, path: 'sing-sub/templates/new.json' });
    const deleted = (await store.read('primary')).snapshot;
    expect(deleted.metadata!.entities['sing-sub/templates/new.json']).toBeUndefined();
    expect(deleted.profiles[0].templateUrl).toBe('');
  });
});
