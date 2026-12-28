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
  schemaVersion: 6,
  workspaceId: 'workspace-1',
  revisionId: 'revision-1',
  previousRevisionId: null,
  createdAt: now,
  settings: { tokenVersion: 1 },
  profiles: [],
  assets: { nodes: {}, templates: {} },
  metadata: { schemaVersion: 1, entities: {} },
};

describe('R2 workspace schemas', () => {
  it('accepts the canonical version 6 workspace and version 2 head', () => {
    expect(workspaceSnapshotSchema.parse(snapshot)).toEqual(snapshot);
    expect(workspaceHeadSchema.safeParse({
      schemaVersion: 2,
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
      assets: { nodes: {}, templates: {}, patches: {} },
    }).success).toBe(false);
  });

  it('rejects retired workspace versions and collections', () => {
    for (const schemaVersion of [2, 3, 4, 5]) {
      expect(workspaceSnapshotSchema.safeParse({ ...snapshot, schemaVersion }).success).toBe(false);
    }
    expect(workspaceHeadSchema.safeParse({
      schemaVersion: 1,
      workspaceId: 'workspace-1',
      currentRevision: 'revision-1',
      previousRevision: null,
      updatedAt: now,
      contentHash: hash,
    }).success).toBe(false);
    expect(workspaceSnapshotSchema.safeParse({ ...snapshot, assets: { ...snapshot.assets, rulesets: {} } }).success).toBe(false);
    expect(workspaceSnapshotSchema.safeParse({ ...snapshot, assets: { ...snapshot.assets, adapters: {} } }).success).toBe(false);
  });

  it('rejects retired workspace fields', () => {
    expect(workspaceSnapshotSchema.safeParse({ ...snapshot, sync: {} }).success).toBe(false);
    expect(workspaceSnapshotSchema.safeParse({ ...snapshot, settings: { ...snapshot.settings, owner: 'user' } }).success).toBe(false);
  });

  it('rejects secrets and unknown fields in exportable revisions', () => {
    expect(workspaceSnapshotSchema.safeParse({ ...snapshot, pat: 'secret' }).success).toBe(false);
  });

  it('rejects retired GitHub credentials', () => {
    expect(privateCredentialsSchema.safeParse({
      schemaVersion: 1,
      workspaceId: 'workspace-1',
      github: { pat: 'secret', owner: 'owner', repo: 'repo', defaultBranch: 'main' },
      updatedAt: now,
    }).success).toBe(false);
  });

});

describe('R2 object key codec', () => {
  it('generates scoped keys for every object family', () => {
    expect(r2ObjectKeys.head('workspace-1')).toBe('workspaces/workspace-1/head.json');
    expect(r2ObjectKeys.revision('workspace-1', 'revision-1'))
      .toBe('workspaces/workspace-1/v6/revisions/revision-1.json');
    expect(r2ObjectKeys.privateCredentials('workspace-1'))
      .toBe('workspaces/workspace-1/private/credentials.json');

  });

  it.each(['', '../other', 'nested/id', '.hidden'])('rejects unsafe segment %s', value => {
    expect(() => r2ObjectKeys.head(value)).toThrow('Invalid R2 workspace ID');
  });
});
