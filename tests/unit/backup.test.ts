import { describe, expect, it } from 'vitest';
import { formatBackup, parseBackup, type Backup } from '../../shared/backup';
import { compareBackup } from '../../worker/application/backup';

const fixture: Backup = {
  sourceRevision: 'r1',
  nodeOrder: ['Local', 'Remote'],
  entries: [
    { section: 'Configs', name: 'Home', note: '', content: { template: 'Base', nodes: ['Local', 'Remote'], rules: [], inboundRules: [] } },
    { section: 'Subscriptions', name: 'Remote', note: '', content: { url: 'https://fixture.example/private', intervalHours: 0 } },
    { section: 'Nodes', name: 'Local', note: '\n# heading\n```json\n\\raw\n\nend\n', content: { outbounds: [] } },
    { section: 'Templates', name: 'Base', note: 'plain', content: { route: {}, dns: {} } },
  ],
};
const text = formatBackup(fixture);
const preview = (input: string) => compareBackup(fixture, input, () => undefined).preview;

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
    ['### Local', '### remote', 'duplicate'], ['"version": 1', '"version": 42', 'version'],
    ['"dns": {}', '"route": {}', 'json'], ['"route": {}', '"route": ,', 'json'],
    ['"Base"', '"Gone"', 'reference'], ['"intervalHours": 0', '"intervalHours": 1', 'invalid'],
    ['### Base', '#### Base', 'structure'], ['## Configs', '## Configs\n## Configs', 'structure'],
  ])('rejects %s replaced by %s', (before, after, code) => {
    const result = preview(text.replace(before, after));
    expect(result.issues.some(issue => issue.code === code && issue.line > 0)).toBe(true);
    expect(result.changes).toEqual([]);
  });
  it('reports a changed source without revealing either secret', () => {
    const result = preview(text.replace('/private', '/changed-secret'));
    expect(result.changes).toHaveLength(1);
    expect(result.changes[0].after).not.toBe(result.changes[0].before);
    expect(JSON.stringify(result)).not.toMatch(/private|\/changed|fixture\.example/);
  });
});
