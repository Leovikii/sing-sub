import { describe, expect, it } from 'vitest';
import type { PrivateCredentials } from '../../shared';
import { WorkspaceConflictError } from '../../worker/application/errors/workspace-conflict';
import { R2PrivateMetadataStore } from '../../worker/infrastructure/r2/r2-private-metadata-store';
import { InMemoryR2Bucket } from '../fakes/in-memory-r2-bucket';

function credentials(pat = 'github-token'): PrivateCredentials {
  return {
    schemaVersion: 1,
    workspaceId: 'workspace-1',
    github: {
      pat,
      owner: 'owner',
      repo: 'repo',
      defaultBranch: 'main',
    },
    updatedAt: '2026-07-14T12:00:00.000Z',
  };
}

describe('R2PrivateMetadataStore', () => {
  it('creates, reads, and conditionally updates private credentials', async () => {
    const store = new R2PrivateMetadataStore(new InMemoryR2Bucket());
    const initialVersion = await store.create(credentials());

    await expect(store.read('workspace-1')).resolves.toMatchObject({
      credentials: { github: { pat: 'github-token' } },
      version: initialVersion,
    });

    const next = credentials('rotated-token');
    const nextVersion = await store.update(next, initialVersion);
    expect(nextVersion).not.toBe(initialVersion);
    await expect(store.read('workspace-1')).resolves.toMatchObject({
      credentials: { github: { pat: 'rotated-token' } },
      version: nextVersion,
    });
  });

  it('rejects a credential update with a stale ETag', async () => {
    const store = new R2PrivateMetadataStore(new InMemoryR2Bucket());
    const initialVersion = await store.create(credentials());
    await store.update(credentials('rotated-token'), initialVersion);

    await expect(store.update(credentials('stale-token'), initialVersion))
      .rejects.toBeInstanceOf(WorkspaceConflictError);
  });
});
