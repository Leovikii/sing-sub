import { describe, expect, it, vi } from 'vitest';
import { executeWorkspaceCommand } from '../../worker/application/commands/execute-workspace-command';
import { InMemoryWorkspaceStore } from '../fakes/in-memory-workspace-store';
import { metadataSnapshot } from '../fakes/metadata-fixture';

const command = { workspaceId: 'primary', expectedRevision: 'r1', revisionId: 'r2', createdAt: '2026-11-01T00:00:00.000Z' };

describe('workspace application command', () => {
  it('publishes against the expected revision without copying unedited bodies', async () => {
    const store = new InMemoryWorkspaceStore('primary', metadataSnapshot());
    const current = await store.read('primary');
    const result = await executeWorkspaceCommand(store, command, draft => {
      draft.profiles = [];
    }, current);
    expect(result).toMatchObject({ revision: 'r2', previousRevision: 'r1', snapshot: { profiles: [] } });
    expect(result.snapshot.assets).toBe(current.snapshot.assets);
    expect(current.snapshot.profiles).toHaveLength(1);
    expect((await store.read('primary')).snapshot.profiles).toEqual([]);
  });

  it('rejects a stale command before executing its update', async () => {
    const store = new InMemoryWorkspaceStore('primary', metadataSnapshot());
    const update = vi.fn();
    await expect(executeWorkspaceCommand(store, { ...command, expectedRevision: 'r0' }, update))
      .rejects.toMatchObject({ expectedRevision: 'r0', actualRevision: 'r1' });
    expect(update).not.toHaveBeenCalled();
  });

  it('lets the store reject a race after the command read', async () => {
    const store = new InMemoryWorkspaceStore('primary', metadataSnapshot());
    const first = await store.read('primary');
    await executeWorkspaceCommand(store, command, draft => { draft.profiles = []; });
    await expect(executeWorkspaceCommand(store, command, () => {}, first)).rejects.toMatchObject({ actualRevision: 'r2' });
  });
});
