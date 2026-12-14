import { metadataSnapshot } from '../fakes/metadata-fixture';
import { describe, expect, it } from 'vitest';
import { entityMetadataSchema, portableMetadataSchema, workspaceSnapshotSchema } from '../../shared';
import { projectWorkspace, persistCurrentWorkspace, splitAsset } from '../../worker/lib/workspace-metadata';

describe('unified metadata boundary', () => {
  it('keeps one authoritative metadata section and preserves known times and business keys', () => {
    const result = persistCurrentWorkspace(metadataSnapshot());
    expect(result.schemaVersion).toBe(5);
    expect(result.profiles[0]).not.toHaveProperty('order');
    expect(result.profiles[0]).not.toHaveProperty('note');
    expect(result.assets.templates.base).not.toHaveProperty('updatedAt');
    expect(result.assets.templates.base.content).not.toHaveProperty('note');
    expect(result.metadata.entities['sing-sub/configs/home.json'].createdAt).toBe(new Date(1234567890123).toISOString());
    expect(result.metadata.entities['sing-sub/templates/base.json'].editor?.annotations).toEqual([{ direction: 'outbound', tag: 'proxy', note: 'private-child' }]);
    expect(JSON.stringify(result.assets)).toContain('business');
    expect(JSON.stringify(result.assets)).not.toContain('private');
    expect(persistCurrentWorkspace(projectWorkspace(result))).toEqual(result);
  });
  it('rejects embedded management fields at both levels', () => {
    for (const content of [{ note: 'root' }, { outbounds: [{ tag: 'a', _sing_sub: {} }] }]) {
      expect(() => splitAsset({ path: 'sing-sub/nodes/x.json', content })).toThrow('Management fields');
    }
  });
  it('rejects unknown fields, invalid times and metadata attached to the wrong kind', () => {
    expect(entityMetadataSchema.safeParse({ updatedAt: 'yesterday' }).success).toBe(false);
    expect(entityMetadataSchema.safeParse({ secret: 'no' }).success).toBe(false);
    expect(portableMetadataSchema.safeParse({ schemaVersion: 1, entities: { 'sing-sub/nodes/a.json': { contentHash: 'a'.repeat(64), display: { outboundOrder: [] } } } }).success).toBe(false);
  });
  it('rejects incomplete or mixed v5 snapshots without stripping legal business keys', () => {
    const valid = persistCurrentWorkspace(metadataSnapshot());
    expect(workspaceSnapshotSchema.safeParse(valid).success).toBe(true);
    const missing = structuredClone(valid); delete missing.metadata.entities['sing-sub/templates/base.json'];
    expect(workspaceSnapshotSchema.safeParse(missing).success).toBe(false);
    const mixed = structuredClone(valid); mixed.assets.templates.base.content = { note: 'leak', outbounds: [] };
    expect(workspaceSnapshotSchema.safeParse(mixed).success).toBe(false);
    const identity = structuredClone(valid); identity.assets.templates.base.path = 'sing-sub/templates/other.json';
    expect(workspaceSnapshotSchema.safeParse(identity).success).toBe(false);
  });
});
