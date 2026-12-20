import { describe, expect, it } from 'vitest';
import { backupModules, formatBackup, moduleOf, parseBackup, type Backup } from '../../shared/backup';
import { compareBackup } from '../../worker/application/backup';

const fixture: Backup = {
  sourceRevision: 'r1',
  entries: [
    { section: 'Configs', name: 'Home', note: '', content: { template: 'Base', nodes: ['Local', 'Remote'], rules: [], inboundRules: [] } },
    { section: 'Subscriptions', name: 'Remote', note: '', content: { url: 'https://fixture.example/private', intervalHours: 0 } },
    { section: 'Nodes', name: 'Local', note: '\n# heading\n```json\n\\raw\n\nend\n', content: { outbounds: [] } },
    { section: 'Templates', name: 'Base', note: 'plain', content: { route: {}, dns: {} } },
  ],
};
const text = formatBackup(fixture);
const preview = (input: string) => compareBackup(fixture, parseBackup(input), () => undefined, { profiles: [], assets: { nodes: {}, templates: {} } }).preview;

describe('editable backups', () => {
  it('round trips escaped notes, ordering, CRLF and independent JSON documents', () => {
    const parsed = parseBackup(text.replaceAll('\n', '\r\n'));
    expect(parsed.issues).toEqual([]);
    expect(parsed.data).toEqual(fixture);
    expect(preview(text)).toMatchObject({ unchanged: 4, issues: [], changes: [] });
    expect(preview(text.replace('"route": {},\n  "dns": {}', '"dns": {}, "route": {}')).changes).toEqual([]);
  });
  it.each([
    ['## Nodes', '', 'structure'], ['## Nodes', '## Unknown', 'structure'],
    ['### Local: Local', '### Local: remote', 'duplicate'], ['"version": 2', '"version": 42', 'version'],
    ['"dns": {}', '"route": {}', 'json'], ['"route": {}', '"route": ,', 'json'],
    ['"Base"', '"Gone"', 'reference'], ['"intervalHours": 0', '"intervalHours": 1', 'invalid'],
    ['### Base', '#### Base', 'structure'], ['## Configs', '## Configs\n## Configs', 'structure'],
  ])('rejects %s replaced by %s', (before, after, code) => {
    const result = preview(text.replace(before, after));
    expect(result.issues.some(issue => issue.code === code && issue.line > 0)).toBe(true);
    expect(result.changes).toEqual([]);
  });
  it.each([1, 2, 3, 4, 5, 6, 7])('round trips module mask %i with no extra sections', mask => {
    const modules = backupModules.filter((_, index) => mask & (1 << index));
    const input = formatBackup({ ...fixture, modules });
    const { data, issues } = parseBackup(input);
    expect(issues).toEqual([]);
    expect(data.modules ?? backupModules).toEqual(modules);
    expect(data.entries).toEqual(fixture.entries.filter(entry => modules.includes(moduleOf(entry.section))));
    expect(input).not.toMatch(/nodeOrder|## Subscriptions/);
    expect(formatBackup(data)).toBe(input);
  });
  it('rejects inconsistent scopes, missing type prefixes and unknown fields', () => {
    const partial = formatBackup({ ...fixture, modules: ['nodes'] });
    for (const invalid of [partial.replace('## Nodes', ''), partial + '\n## Templates',
      partial.replace('Remote: ', ''), partial.replace('Local: ', 'Other: '),
      partial.replace('"nodes"', '"bad"'), partial.replace('"nodes"', '"nodes", "nodes"'),
      partial.replace('"nodes"', ''), partial.replace('"modules"', '"nodeOrder"')]) {
      expect(parseBackup(invalid).issues.length).toBeGreaterThan(0);
    }
  });
  it('ignores section order and reports reordering within nodes without changing profiles', () => {
    const sections = text.split('## Configs');
    const [configs, rest] = sections[1].split('## Nodes');
    expect(preview(sections[0] + '## Nodes' + rest + '## Configs' + configs).changes).toEqual([]);
    const changed = preview(formatBackup({ ...fixture, entries: [...fixture.entries].reverse() }));
    expect(changed.changes.map(change => change.name)).toEqual(['Local', 'Remote']);
    expect(changed.changes[0]).toMatchObject({ before: expect.stringMatching(/^#2/), after: expect.stringMatching(/^#1/) });
  });
  // TEMP-COMPAT[B4-02][remove-before=3.2.0] Verify v1 migration and remove with the v1 reader.
  it('converts v1 mixed order and default order to v2', () => {
    const old = text.replace('"version": 2', '"version": 1').replace('## Nodes', '## Subscriptions')
      .replace('### Remote: ', '### ').replace('### Local: ', '## Nodes\n### ');
    expect(parseBackup(old).data.entries).toEqual(fixture.entries);
    const mixed = parseBackup(old.replace('"version": 1', '"version": 1, "nodeOrder": ["Local", "Remote"]'));
    expect(mixed.issues).toEqual([]);
    expect(mixed.data.entries.map(e => e.name)).toEqual(['Home', 'Local', 'Remote', 'Base']);
    expect(parseBackup(formatBackup(mixed.data)).data).toEqual(mixed.data);
    expect(parseBackup(old.replace('## Subscriptions', '')).issues.length).toBeGreaterThan(0);
  });
  it('reports a changed source without revealing either secret', () => {
    const result = preview(text.replace('/private', '/changed-secret'));
    expect(result.changes).toHaveLength(1);
    expect(result.changes[0].after).not.toBe(result.changes[0].before);
    expect(JSON.stringify(result)).not.toMatch(/private|\/changed|fixture\.example/);
  });
});
