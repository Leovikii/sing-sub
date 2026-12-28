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
  it('round trips multiline notes, ordering, CRLF and independent JSON documents', () => {
    const parsed = parseBackup(text.replaceAll('\n', '\r\n'));
    expect(parsed.issues).toEqual([]);
    expect(parsed.data).toEqual(fixture);
    expect(preview(text)).toMatchObject({ unchanged: 4, issues: [], changes: [] });
    expect(preview(text.replace('"route": {},\n        "dns": {}', '"dns": {}, "route": {}')).changes).toEqual([]);
  });
  it.each([
    ['\n  "nodes": [', '\n  "unknown": [', 'structure'],
    ['"name": "Local"', '"name": "remote"', 'duplicate'],
    ['"version": 3', '"version": 42', 'version'],
    ['"version": 3', '"version": 2', 'version'],
    ['"dns": {}', '"route": {}', 'json'],
    ['"route": {}', '"route": ,', 'json'],
    ['"Base"', '"Gone"', 'reference'],
    ['"intervalHours": 0', '"intervalHours": 1', 'invalid'],
    ['"type": "local"', '"type": "other"', 'structure'],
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
    expect(formatBackup(data)).toBe(input);
  });
  it('rejects inconsistent scopes, missing types and unknown fields', () => {
    const partial = formatBackup({ ...fixture, modules: ['nodes'] });
    for (const invalid of [
      partial.replace('"nodes": [', '"templates": ['),
      partial.replace('"modules": [\n    "nodes"\n  ],', '"modules": ["nodes"],\n  "templates": [],'),
      partial.replace('"type": "remote",', ''),
      partial.replace('"type": "local"', '"type": "other"'),
      partial.replace('"nodes"', '"bad"'),
      partial.replace('"nodes"', '"nodes", "nodes"'),
      partial.replace('"nodes"', ''),
      partial.replace('"modules"', '"nodeOrder"'),
      '[]',
    ]) {
      expect(parseBackup(invalid).issues.length).toBeGreaterThan(0);
    }
  });
  it('ignores module key order and reports reordering within nodes without changing profiles', () => {
    const obj = JSON.parse(text) as Record<string, unknown>;
    const reordered = JSON.stringify({ version: obj.version, sourceRevision: obj.sourceRevision, templates: obj.templates, nodes: obj.nodes, configs: obj.configs });
    expect(preview(reordered).changes).toEqual([]);
    const changed = preview(formatBackup({ ...fixture, entries: [...fixture.entries].reverse() }));
    expect(changed.changes.map(change => change.name)).toEqual(['Local', 'Remote']);
    expect(changed.changes[0]).toMatchObject({ before: expect.stringMatching(/^#2/), after: expect.stringMatching(/^#1/) });
  });
  it('reports a changed source without revealing either secret', () => {
    const result = preview(text.replace('/private', '/changed-secret'));
    expect(result.changes).toHaveLength(1);
    expect(result.changes[0].after).not.toBe(result.changes[0].before);
    expect(JSON.stringify(result)).not.toMatch(/private|\/changed|fixture\.example/);
  });

  it('supports remote templates symmetrically and defaults omitted template type to local', () => {
    const legacyJson = JSON.stringify({
      version: 3,
      sourceRevision: 'r1',
      configs: [],
      nodes: [],
      templates: [{ name: 'Base', note: 'plain', content: { route: {}, dns: {} } }],
    });
    const parsedLegacy = parseBackup(legacyJson);
    expect(parsedLegacy.issues).toEqual([]);
    expect(parsedLegacy.data.entries[0]).toMatchObject({ section: 'Templates', name: 'Base' });

    const withRemoteTemplate: Backup = {
      sourceRevision: 'r1',
      entries: [
        { section: 'RemoteTemplates', name: 'RemoteBase', note: '', content: { url: 'https://fixture.example/tpl.json', intervalHours: 24 } },
      ],
    };
    const formatted = formatBackup(withRemoteTemplate);
    expect(JSON.parse(formatted).templates).toEqual([
      { type: 'remote', name: 'RemoteBase', content: { url: 'https://fixture.example/tpl.json', intervalHours: 24 } },
    ]);
    const parsedRemote = parseBackup(formatted);
    expect(parsedRemote.issues).toEqual([]);
    expect(parsedRemote.data.entries).toEqual(withRemoteTemplate.entries);
    expect(parseBackup(formatted.replace('"type": "remote"', '"type": "other"')).issues.length).toBeGreaterThan(0);
  });
});
