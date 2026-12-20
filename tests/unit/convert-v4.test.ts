// TEMP-COMPAT[B3-15][remove-before=3.2.0] Beta migration only. Remove after verified v6 cutover.
import { describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { convertV4 } from '../../scripts/convert-v4.mjs';
import { parseBackup } from '../../shared/backup';

describe('offline v4 conversion', () => {
  it('requires explicit consent for subscriptions without sources and preserves notes and references', async () => {
    const root = await mkdtemp(join(tmpdir(), 'sing-sub-v4-'));
    try {
      const put = (name: string, value: unknown) => writeFile(join(root, name), JSON.stringify(value));
      const profile = 'sing-sub/configs/home.json';
      const nodes = 'sing-sub/nodes/list.json';
      const contentHash = 'a'.repeat(64);
      const manifest = { schemaVersion: 4, format: 'sing-sub-editable-sync', workspaceId: 'primary', workspaceRevision: 'r1',
        baseRemoteRevision: null, exportedAt: new Date().toISOString(), contentHash,
        files: [profile, 'sing-sub/metadata.json', nodes].map(path => ({ path, contentHash, size: 10 })) };
      await mkdir(join(root, 'configs'));
      await mkdir(join(root, 'nodes'));
      await put('manifest.json', manifest);
      await put('metadata.json', { schemaVersion: 1, entities: {
        [profile]: { note: 'keep me' }, [nodes]: { editor: { remoteSubscription: { enabled: false } } },
      } });
      await put('configs/home.json', { name: 'home', templateUrl: '', nodesPaths: [nodes], rules: [], inboundRules: [] });
      await put('nodes/list.json', { outbounds: [{ type: 'http', tag: 'proxy' }] });
      await expect(convertV4(root)).rejects.toThrow('--as-local');
      const text = await convertV4(root, true);
      expect(text).toContain('"version": 2');
      expect(text).toContain('### Local: list');
      const result = parseBackup(text);
      expect(result.issues).toEqual([]);
      expect(result.data.entries).toMatchObject([
        { name: 'home', note: 'keep me', content: { nodes: ['list'] } },
        { section: 'Nodes', name: 'list', content: { outbounds: [{ tag: 'proxy' }] } },
      ]);
      await put('manifest.json', { ...manifest, schemaVersion: 3 });
      await expect(convertV4(root, true)).rejects.toThrow();
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
