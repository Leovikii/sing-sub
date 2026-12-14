import { describe, expect, it } from 'vitest';
import type { PrivateCredentials } from '../../shared';
import { WorkspaceConflictError } from '../../worker/application/errors/workspace-conflict';
import { connectGithubSync, disconnectGithubSync } from '../../worker/application/sync/manage-sync-connection';
import { R2PrivateMetadataStore } from '../../worker/infrastructure/r2/r2-private-metadata-store';
import { InMemoryR2Bucket } from '../fakes/in-memory-r2-bucket';
import { r2ObjectKeys } from '../../worker/infrastructure/r2/r2-object-keys';

const secret = 'subscription-secret-with-at-least-32-bytes';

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
  it('drops only the retired compiler on credential reads and cleans it on the next CAS', async () => {
    const bucket = new InMemoryR2Bucket();
    const store = new R2PrivateMetadataStore(bucket, secret);
    const workspace = 'workspace-1';
    const key = r2ObjectKeys.privateCredentials(workspace);
    const path = 'sing-sub/nodes/a.json';
    const id = crypto.randomUUID();
    await store.create(credentials());
    await store.stage(workspace, path, id, { url: 'https://fixture.example/' });
    const original = JSON.parse(await (await bucket.get(key))!.text());
    const legacy = { ...original, srsCompiler: { enabled: true } };
    bucket.forcePut(key, JSON.stringify(legacy));
    expect((await store.read(workspace))?.credentials).not.toHaveProperty('srsCompiler');
    expect((await store.source(workspace, path, id)).url).toBe('https://fixture.example/');
    expect(await (await bucket.get(key))!.text()).toBe(JSON.stringify(legacy));
    await store.discard(workspace, path, id);
    const cleaned = JSON.parse(await (await bucket.get(key))!.text());
    expect(cleaned).not.toHaveProperty('srsCompiler');
    expect(cleaned.github).toEqual(original.github);
    bucket.forcePut(key, JSON.stringify({ ...legacy, unexpected: true }));
    await expect(store.read(workspace)).rejects.toThrow();
  });
  it.each(['reconnect', 'disconnect'] as const)('can %s after a signing secret change while preserving CAS and other credentials', async (action) => {
    const bucket = new InMemoryR2Bucket();
    const oldStore = new R2PrivateMetadataStore(bucket, secret);
    const store = new R2PrivateMetadataStore(bucket, 'different-secret-with-at-least-32-bytes');
    const previous = credentials();
    const { workspaceId, updatedAt } = previous;
    previous.remoteSubscriptions = { 'sing-sub/nodes/base.json': {} };
    const version = await oldStore.create(previous);

    await expect(store.read(workspaceId)).rejects.toMatchObject({ reason: 'Stored GitHub credential could not be decrypted' });
    const recovered = await store.read(workspaceId, { allowUnreadableGithubPat: true });
    expect(recovered).toEqual({ version, credentials: { schemaVersion: 1, workspaceId, updatedAt, remoteSubscriptions: previous.remoteSubscriptions } });
    const latest = { ...previous, remoteSubscriptions: { ...previous.remoteSubscriptions, 'sing-sub/nodes/second.json': {} } };
    await oldStore.update(latest, version);
    await expect(store.update(recovered!.credentials, version)).rejects.toBeInstanceOf(WorkspaceConflictError);

    const replacement = credentials('replacement-token').github!;
    if (action === 'reconnect') {
      await expect(connectGithubSync(store, {
        async connect(input) { return { ...input, defaultBranch: 'main' }; },
        create() { throw new Error('Unexpected gateway creation'); },
      }, workspaceId, replacement)).resolves.toMatchObject({ connected: true, repository: 'owner/repo' });
    } else {
      await expect(disconnectGithubSync(store, workspaceId)).resolves.toMatchObject({ connected: false });
    }
    const current = await store.read(workspaceId);
    expect(current?.credentials.remoteSubscriptions).toEqual(latest.remoteSubscriptions);
    expect(current?.credentials.github).toEqual(action === 'reconnect' ? replacement : undefined);
  });
  it('creates, reads, and conditionally updates private credentials', async () => {
    const bucket = new InMemoryR2Bucket();
    const store = new R2PrivateMetadataStore(bucket, secret);
    const initialVersion = await store.create(credentials());
    const body = await (await bucket.get(r2ObjectKeys.privateCredentials('workspace-1')))?.text();
    expect(body).not.toContain('github-token');
    expect(JSON.parse(body!)).toMatchObject({ github: { pat: { version: 1, iv: expect.any(String), ciphertext: expect.any(String) } } });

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
    const store = new R2PrivateMetadataStore(new InMemoryR2Bucket(), secret);
    const initialVersion = await store.create(credentials());
    await store.update(credentials('rotated-token'), initialVersion);

    await expect(store.update(credentials('stale-token'), initialVersion))
      .rejects.toBeInstanceOf(WorkspaceConflictError);
  });

  it('reads legacy plaintext and encrypts on the next CAS write, rejecting the wrong key or repository', async () => {
    const bucket = new InMemoryR2Bucket();
    const key = r2ObjectKeys.privateCredentials('workspace-1');
    bucket.forcePut(key, JSON.stringify(credentials()));
    const store = new R2PrivateMetadataStore(bucket, secret);
    const previous = await store.read('workspace-1');
    expect(previous?.credentials).toEqual(credentials());
    await store.update(previous!.credentials, previous!.version);
    const body = await (await bucket.get(key))!.text();
    expect(body).not.toContain('github-token');
    const wrongKey = new R2PrivateMetadataStore(bucket, 'different-secret-with-at-least-32-bytes');
    await expect(wrongKey.read('workspace-1')).rejects.toMatchObject({ reason: 'Stored GitHub credential could not be decrypted' });
    const edited = JSON.parse(body);
    edited.github.repo = 'different-repo';
    bucket.forcePut(key, JSON.stringify(edited));
    await expect(store.read('workspace-1')).rejects.toMatchObject({ reason: 'Stored GitHub credential could not be decrypted' });
  });
});
