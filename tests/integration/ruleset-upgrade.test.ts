import { describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { prepareUpgrade } from '../../worker/compat/v3.2.0/prepare-upgrade';
import { canonicalJson, compareLegacyKeys, sha256Hex } from '../../worker/domain/revisions/canonical-json';
import { r2ObjectKeys } from '../../worker/infrastructure/r2/r2-object-keys';
import { R2WorkspaceStore } from '../../worker/infrastructure/r2/r2-workspace-store';
import { persistWorkspace } from '../../worker/lib/workspace-metadata';
import { InMemoryR2Bucket } from '../fakes/in-memory-r2-bucket';
import { legacySnapshot } from '../fakes/metadata-fixture';

async function fixture() {
  const previous = legacySnapshot();
  previous.assets.rulesets.legacy = { path: 'sing-sub/rulesets/legacy.json', content: { version: 2, rules: [] } };
  const current = persistWorkspace({ ...previous, revisionId: 'r2', previousRevisionId: 'r1' });
  current.assets.templates.base.content = { route: { rule_set: [
    { url: 'https://self.test/rules/previous-secret/legacy.srs' },
    { url: 'https://external.test/rules/keep.json' },
  ] }, log: { level: 'info' } };
  current.profiles[0].templateUrl = current.assets.templates.base.path;
  const head = { schemaVersion: 1, workspaceId: 'primary', currentRevision: 'r2', previousRevision: 'r1',
    updatedAt: current.createdAt, contentHash: await sha256Hex(canonicalJson(current)) };
  const bucket = new InMemoryR2Bucket();
  const headKey = r2ObjectKeys.head('primary');
  const headObject = (await bucket.put(headKey, JSON.stringify(head)))!;
  for (const object of [previous, current]) bucket.forcePut(r2ObjectKeys.revision('primary', object.revisionId), JSON.stringify(object));
  return { input: { head, current, previous, expectedHeadEtag: headObject.etag, origin: 'https://self.test' }, bucket, headKey };
}

describe('3.2 rule set retirement', () => {
  it('runs the offline CLI against an old hash and writes reviewable, reproducible candidates', async () => {
    const { input } = await fixture();
    input.current.assets.templates.base.content = { Z: 1, a: 2, ...input.current.assets.templates.base.content as object };
    input.head.contentHash = await sha256Hex(canonicalJson(input.current, compareLegacyKeys));
    expect(input.head.contentHash).not.toBe(await sha256Hex(canonicalJson(input.current)));
    const root = await mkdtemp(join(tmpdir(), 'sing-sub-upgrade-test-'));
    try {
      const source = join(root, 'source');
      await mkdir(source);
      const backups = { head: input.head, current: input.current, previous: input.previous };
      await Promise.all(Object.entries(backups).map(([name, value]) =>
        writeFile(join(source, `${name}.json`), JSON.stringify(value))));
      const run = (directory: string) => promisify(execFile)(process.execPath, [
        'scripts/prepare-workspace-upgrade.mjs', source, directory, input.expectedHeadEtag, input.origin,
      ], { timeout: 12_000, windowsHide: true });
      const first = join(root, 'first');
      const second = join(root, 'second');
      await run(first);
      await run(second);
      const report = await readFile(join(first, 'report.json'), 'utf8');
      expect(report).toContain('\n  "expectedHeadEtag"');
      expect(report).not.toContain('previous-secret');
      const expected = await prepareUpgrade(input);
      for (const name of ['head.json', 'report.json', ...expected.revisions.map(item => `${item.snapshot.revisionId}.json`)]) {
        expect(await readFile(join(first, name), 'utf8')).toBe(await readFile(join(second, name), 'utf8'));
      }
      expect(JSON.parse(await readFile(join(first, 'head.json'), 'utf8'))).toEqual(expected.head);
      if (process.platform !== 'win32') {
        expect((await stat(first)).mode & 0o777).toBe(0o700);
        expect((await stat(join(first, 'report.json'))).mode & 0o777).toBe(0o600);
      }
      input.current.assets.templates.base.content = { changed: true };
      await writeFile(join(source, 'current.json'), JSON.stringify(input.current));
      await expect(run(join(root, 'rejected'))).rejects.toMatchObject({
        stderr: expect.stringContaining('The supplied current revision does not match the head chain or hash'),
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 45_000);

  it('prepares deterministic candidates, preserves business JSON and reports local references without exposing tokens', async () => {
    const { input, bucket, headKey } = await fixture();
    const plan = await prepareUpgrade(input);
    expect(await prepareUpgrade(input)).toEqual(plan);
    expect(plan.revisions).toHaveLength(2);
    expect(plan.revisions[0].snapshot.revisionId).toBe(plan.head.previousRevision);
    expect(plan.report.ruleReferences).toEqual([{ template: 'sing-sub/templates/base.json', field: '/route/rule_set/0/url', profiles: ['home'] }]);
    const multiDomain = await prepareUpgrade({ ...input, additionalOrigins: ['https://external.test'] });
    expect(multiDomain.report.ruleReferences.map(reference => reference.field)).toEqual(['/route/rule_set/0/url', '/route/rule_set/1/url']);
    expect(JSON.stringify(plan.report)).not.toContain('previous-secret');
    for (const { snapshot } of plan.revisions) {
      expect(snapshot.schemaVersion).toBe(5);
      expect(snapshot).not.toHaveProperty('builds');
      expect(snapshot.assets).not.toHaveProperty('rulesets');
      expect(snapshot.metadata.entities).not.toHaveProperty(['sing-sub/rulesets/legacy.json']);
      await bucket.put(r2ObjectKeys.revision('primary', snapshot.revisionId), JSON.stringify(snapshot), { onlyIf: { etagDoesNotMatch: '*' } });
    }
    expect(await bucket.put(headKey, JSON.stringify(plan.head), { onlyIf: { etagMatches: 'wrong-etag' } })).toBeNull();
    expect(await bucket.put(headKey, JSON.stringify(plan.head), { onlyIf: { etagMatches: plan.report.expectedHeadEtag } })).not.toBeNull();
    const store = new R2WorkspaceStore(bucket);
    const read = (await store.read('primary')).snapshot;
    expect(JSON.stringify(read.assets.templates.base.content)).toBe(JSON.stringify(input.current.assets.templates.base.content));
    expect(read.metadata!.entities['sing-sub/templates/base.json']).toEqual(input.current.metadata.entities['sing-sub/templates/base.json']);
    expect(await (await bucket.get(r2ObjectKeys.revision('primary', 'r2')))!.text()).toBe(JSON.stringify(input.current));
    expect((await store.readRevision('primary', plan.head.previousRevision!)).schemaVersion).toBe(5);
  });

  it('rejects a changed source revision before producing candidates', async () => {
    const { input } = await fixture();
    input.current.assets.templates.base.content = { changed: true };
    await expect(prepareUpgrade(input)).rejects.toThrow('head chain or hash');
  });
});
