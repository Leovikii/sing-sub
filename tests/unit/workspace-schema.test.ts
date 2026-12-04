import { describe, expect, it } from 'vitest';
import {
  privateCredentialsSchema,
  workspaceHeadSchema,
  workspaceSnapshotSchema,
} from '../../shared';
import { r2ObjectKeys } from '../../worker/infrastructure/r2/r2-object-keys';

const hash = 'a'.repeat(64);
const now = '2026-07-14T12:00:00.000Z';

const snapshot = {
  schemaVersion: 3,
  workspaceId: 'workspace-1',
  revisionId: 'revision-1',
  previousRevisionId: null,
  createdAt: now,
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
  sync: { status: 'never' },
};

describe('R2 workspace schemas', () => {
  it('accepts the canonical version 3 workspace and version 1 head', () => {
    expect(workspaceSnapshotSchema.parse(snapshot)).toEqual(snapshot);
    expect(workspaceHeadSchema.safeParse({
      schemaVersion: 1,
      workspaceId: 'workspace-1',
      currentRevision: 'revision-1',
      previousRevision: null,
      updatedAt: now,
      contentHash: hash,
    }).success).toBe(true);
  });

  it('does not accept legacy patch workspaces', () => {
    expect(workspaceSnapshotSchema.safeParse({
      ...snapshot,
      schemaVersion: 1,
      assets: { nodes: {}, templates: {}, patches: {}, rulesets: {} },
    }).success).toBe(false);
  });

  it('rejects v2 and removed adapter collections', () => {
    expect(workspaceSnapshotSchema.safeParse({ ...snapshot, schemaVersion: 2 }).success).toBe(false);
    expect(workspaceSnapshotSchema.safeParse({ ...snapshot, assets: { ...snapshot.assets, adapters: {} } }).success).toBe(false);
  });

  it('accepts a local workspace without GitHub and rejects partial coordinates', () => {
    const local = structuredClone(snapshot);
    delete (local.settings as Partial<typeof local.settings>).owner;
    delete (local.settings as Partial<typeof local.settings>).repo;
    delete (local.settings as Partial<typeof local.settings>).defaultBranch;
    expect(workspaceSnapshotSchema.safeParse(local).success).toBe(true);

    local.settings.owner = 'owner';
    expect(workspaceSnapshotSchema.safeParse(local).success).toBe(false);
  });

  it('rejects secrets and unknown fields in exportable revisions', () => {
    expect(workspaceSnapshotSchema.safeParse({ ...snapshot, pat: 'secret' }).success).toBe(false);
  });

  it('keeps GitHub credentials in a separate private schema', () => {
    expect(privateCredentialsSchema.safeParse({
      schemaVersion: 1,
      workspaceId: 'workspace-1',
      github: { pat: 'secret', owner: 'owner', repo: 'repo', defaultBranch: 'main' },
      updatedAt: now,
    }).success).toBe(true);
  });

});

describe('R2 object key codec', () => {
  it('generates scoped keys for every object family', () => {
    expect(r2ObjectKeys.head('workspace-1')).toBe('workspaces/workspace-1/head.json');
    expect(r2ObjectKeys.revision('workspace-1', 'revision-1'))
      .toBe('workspaces/workspace-1/revisions/revision-1.json');
    expect(r2ObjectKeys.privateCredentials('workspace-1'))
      .toBe('workspaces/workspace-1/private/credentials.json');

  });

  it.each(['', '../other', 'nested/id', '.hidden'])('rejects unsafe segment %s', value => {
    expect(() => r2ObjectKeys.head(value)).toThrow('Invalid R2 workspace ID');
  });
});
