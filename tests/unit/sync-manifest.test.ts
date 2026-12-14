import { describe, expect, it } from 'vitest';
import { syncManifestSchema, type WorkspaceSnapshot } from '../../shared';
import { exportWorkspaceForSync } from '../../worker/application/sync/export-workspace';
import { SYNC_MANIFEST_PATH } from '../../worker/domain/sync/sync-path';
import { encodeSyncPath, parseSyncPath } from '../../worker/domain/sync/sync-path';
import { sha256Hex } from '../../worker/domain/revisions/canonical-json';

function snapshot(): WorkspaceSnapshot {
  return {
    schemaVersion: 5,
    workspaceId: 'primary',
    revisionId: 'revision-7',
    previousRevisionId: 'revision-6',
    createdAt: '2026-07-15T04:00:00.000Z',
    settings: {
      owner: 'private-owner',
      repo: 'private-repo',
      userLogin: 'Administrator',
      userAvatar: '',
      defaultBranch: 'main',
      tokenVersion: 9,
    },
    profiles: [{
      name: 'default', templateUrl: 'sing-sub/templates/default.json', nodesPaths: [],
      rules: [], inboundRules: [], order: 0,
    }],
    assets: {
      nodes: {},
      templates: {
        default: {
          path: 'sing-sub/templates/default.json',
          content: { experimental: {}, log: { level: 'info' }, inbounds: [], outbounds: [] },
        },
      },
    },
    metadata: { schemaVersion: 1, entities: {} },
    sync: {
      status: 'synced',
      baseWorkspaceRevision: 'revision-6',
      baseRemoteRevision: 'secret-remote-revision',
      baseContentHash: 'b'.repeat(64),
      baseRepository: 'private-owner/private-repo',
    },
  };
}

describe('sync path codec', () => {
  it('roundtrips canonical paths and rejects traversal or nested paths', () => {
    expect(parseSyncPath(encodeSyncPath('nodes', 'private.domains'))).toEqual({
      kind: 'nodes', entityId: 'private.domains',
    });
    expect(parseSyncPath('sing-sub/rulesets/private.json')).toBeNull();
    expect(parseSyncPath('sing-sub/rulesets/../private.json')).toBeNull();
    expect(parseSyncPath('sing-sub/rulesets/nested/private.json')).toBeNull();
    expect(() => encodeSyncPath('configs', '../private')).toThrow('Invalid sync entity ID');
  });
});

describe('workspace sync export', () => {
  it('validates mixed-case paths in the same code point order used for export', async () => {
    const source = snapshot();
    for (const id of ['alpha', 'Zulu']) source.assets.nodes[id] = { path: 'sing-sub/nodes/' + id + '.json', content: {} };
    const { manifest } = await exportWorkspaceForSync(source, { baseRemoteRevision: null, exportedAt: source.createdAt });
    const paths = manifest.files.map(file => file.path);
    expect(paths.indexOf('sing-sub/nodes/Zulu.json')).toBeLessThan(paths.indexOf('sing-sub/nodes/alpha.json'));
    expect(syncManifestSchema.safeParse({ ...manifest, files: [...manifest.files].reverse() }).success).toBe(false);
  });
  it('exports a stable editable tree and manifest without runtime or private metadata', async () => {
    const options = { baseRemoteRevision: 'commit-6', exportedAt: '2026-07-15T05:00:00.000Z' };
    const first = await exportWorkspaceForSync(snapshot(), options);
    const second = await exportWorkspaceForSync(structuredClone(snapshot()), options);

    expect(first).toEqual(second);
    expect(first.files.map(file => file.path)).toEqual([
      'sing-sub/configs/default.json',
      'sing-sub/metadata.json',
      'sing-sub/templates/default.json',
      SYNC_MANIFEST_PATH,
    ]);
    expect(syncManifestSchema.parse(first.manifest)).toEqual(first.manifest);
    expect(first.manifest.schemaVersion).toBe(4);
    expect(first.manifest.files).toHaveLength(3);
    expect(first.manifest.contentHash).toBe(first.serializedHash);
    for (const file of first.businessFiles) {
      expect(file.contentHash).toBe(await sha256Hex(file.content));
    }
    expect(first.manifestHash).toBe(await sha256Hex(first.files.at(-1)!.content));
    expect(first.files[0].content).toContain('\n  "');
    expect(first.files[0].content.endsWith('\n')).toBe(true);
    const template = first.files.find(file => file.path === 'sing-sub/templates/default.json')!.content;
    expect(template.indexOf('"experimental"')).toBeLessThan(template.indexOf('"log"'));
    expect(template.indexOf('"log"')).toBeLessThan(template.indexOf('"inbounds"'));
    expect(template.indexOf('"inbounds"')).toBeLessThan(template.indexOf('"outbounds"'));
    const config = first.files.find(file => file.path === 'sing-sub/configs/default.json')!.content;
    expect(config.indexOf('"name"')).toBeLessThan(config.indexOf('"templateUrl"'));
    expect(config.indexOf('"templateUrl"')).toBeLessThan(config.indexOf('"rules"'));
    const serialized = JSON.stringify(first);
    expect(serialized).not.toContain('private-owner');
    expect(serialized).not.toContain('job-private');
    expect(serialized).not.toContain('secret-remote-revision');
    expect(serialized).not.toContain('authVersion');
    expect(serialized).not.toContain('tokenVersion');
  });

  it('changes only affected file and manifest hashes when content changes', async () => {
    const options = { baseRemoteRevision: null, exportedAt: '2026-07-15T05:00:00.000Z' };
    const initial = await exportWorkspaceForSync(snapshot(), options);
    const changedSnapshot = snapshot();
    changedSnapshot.assets.templates.default.content = { log: { level: 'warn' } };
    const changed = await exportWorkspaceForSync(changedSnapshot, options);

    const initialHashes = Object.fromEntries(initial.files.map(file => [file.path, file.contentHash]));
    const changedHashes = Object.fromEntries(changed.files.map(file => [file.path, file.contentHash]));
    expect(changedHashes['sing-sub/configs/default.json']).toBe(initialHashes['sing-sub/configs/default.json']);
    expect(changedHashes).not.toHaveProperty(['sing-sub/rulesets/direct.json']);
    expect(changedHashes['sing-sub/templates/default.json']).not.toBe(initialHashes['sing-sub/templates/default.json']);
    expect(changed.manifestHash).not.toBe(initial.manifestHash);
  });
});
