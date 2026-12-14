import { describe, expect, it } from 'vitest';
import { sha256Hex } from '../../worker/domain/revisions/canonical-json';
import { importSyncTree, SyncTreeValidationError } from '../../worker/application/sync/import-sync-tree';

async function file(path: string, content: string) {
  return { path, content, contentHash: await sha256Hex(content) };
}

async function importTree(files: Awaited<ReturnType<typeof file>>[]) {
  const entities = Object.fromEntries(files.map(item => [item.path, { contentHash: item.contentHash }]));
  return importSyncTree([...files, await file('sing-sub/metadata.json', JSON.stringify({ schemaVersion: 1, entities }))]);
}

describe('sync tree import', () => {
  it('normalizes formatting and validates profile references', async () => {
    const imported = await importTree([
      await file('sing-sub/configs/default.json', JSON.stringify({
        name: 'default', templateUrl: 'sing-sub/templates/default.json', nodesPaths: [],
        rules: [], inboundRules: [],
      })),
      await file('sing-sub/templates/default.json', '{"route":{},"log":{"level":"info"}}'),
    ]);
    const formattedDifferently = await importTree([
      await file('sing-sub/templates/default.json', '{\n  "log": { "level": "info" },\n  "route": {}\n}\n'),
      await file('sing-sub/configs/default.json', '{"inboundRules":[],"rules":[],"nodesPaths":[],"templateUrl":"sing-sub/templates/default.json","name":"default"}'),
    ]);

    expect(imported.contentHash).toBe(formattedDifferently.contentHash);
    expect(imported.files[0].content.endsWith('\n')).toBe(true);
    expect(imported.files[2].content).toContain('  "log"');
    expect(Object.keys(imported.assets.templates.default.content as Record<string, unknown>))
      .toEqual(['route', 'log']);
    expect(Object.keys(formattedDifferently.assets.templates.default.content as Record<string, unknown>))
      .toEqual(['log', 'route']);
    expect(Object.keys(formattedDifferently.profiles[0])).toEqual([
      'inboundRules', 'rules', 'nodesPaths', 'templateUrl', 'name', 'order',
    ]);
    expect(imported.files[2].content.indexOf('"route"'))
      .toBeLessThan(imported.files[2].content.indexOf('"log"'));
    expect(formattedDifferently.files[2].content.indexOf('"log"'))
      .toBeLessThan(formattedDifferently.files[2].content.indexOf('"route"'));
  });

  it('rejects name mismatches, duplicate case variants, and missing references', async () => {
    await expect(importTree([
      await file('sing-sub/configs/default.json', JSON.stringify({
        name: 'other', templateUrl: '', nodesPaths: [], rules: [], inboundRules: [],
      })),
    ])).rejects.toMatchObject<Partial<SyncTreeValidationError>>({ code: 'NAME_MISMATCH' });

    await expect(importSyncTree([
      await file('sing-sub/nodes/a.json', '[]'),
      await file('sing-sub/nodes/A.json', '[]'),
      await file('sing-sub/metadata.json', JSON.stringify({ schemaVersion: 1, entities: {
        'sing-sub/nodes/a.json': { contentHash: '0'.repeat(64) },
      } })),
    ])).rejects.toMatchObject<Partial<SyncTreeValidationError>>({ code: 'DUPLICATE_PATH' });

    await expect(importTree([
      await file('sing-sub/configs/default.json', JSON.stringify({
        name: 'default', templateUrl: 'sing-sub/templates/missing.json', nodesPaths: [],
        rules: [], inboundRules: [],
      })),
    ])).rejects.toMatchObject<Partial<SyncTreeValidationError>>({ code: 'MISSING_REFERENCE' });
  });

  it('validates every reference after ordered deduplication', async () => {
    const first = 'sing-sub/nodes/first.json';
    const second = 'sing-sub/nodes/second.json';
    const config = await file('sing-sub/configs/default.json', JSON.stringify({
      name: 'default', templateUrl: '', nodesPaths: [second, first, second], rules: [], inboundRules: [],
    }));
    const files = [config, await file(second, '[]')];
    await expect(importTree(files)).rejects.toMatchObject({ code: 'MISSING_REFERENCE' });
    const result = await importTree([...files, await file(first, '{}')]);
    expect(result.profiles[0].nodesPaths).toEqual([second, first]);
  });

  it('rejects removed adapter paths', async () => {
    await expect(importSyncTree([
      await file('sing-sub/adapters/momo.json', '{}'),
      await file('sing-sub/metadata.json', '{"schemaVersion":1,"entities":{}}'),
    ])).rejects.toMatchObject<Partial<SyncTreeValidationError>>({ code: 'UNSUPPORTED_PATH' });
  });
});
