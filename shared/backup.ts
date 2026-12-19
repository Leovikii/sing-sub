import { parseStrictJson } from './strict-json.ts';

export const sections = ['Configs', 'Subscriptions', 'Nodes', 'Templates'] as const;
export type Section = typeof sections[number];
export interface BackupEntry {
  section: Section;
  name: string;
  note: string;
  content: Record<string, unknown>;
}
export interface Backup {
  sourceRevision: string;
  nodeOrder?: string[];
  entries: BackupEntry[];
}
export const backupLimit = 8 * 1024 * 1024;
export type BackupIssue = { line: number; column?: number; code: 'structure' | 'json' | 'duplicate' | 'limit' | 'version' | 'invalid' | 'reference' };
export type BackupChange = { name: string; section: Section; action: 'add' | 'modify' | 'delete'; before?: string; after?: string };
export interface BackupPreview {
  revision: string;
  stale: boolean;
  changes: BackupChange[];
  unchanged: number;
  issues: BackupIssue[];
}

const fence = '```';
const identifier = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const literal = (line: string) => /^(?:\s*#|\s*`{3}|\s*~{3}|\\|\s*$)/.test(line);
function block(value: unknown) {
  return fence + 'json\n' + JSON.stringify(value, null, 2) + '\n' + fence;
}

export function formatBackup({ sourceRevision, nodeOrder, entries }: Backup) {
  const parts = ['# Sing Sub', block({ version: 1, sourceRevision, nodeOrder })];
  for (const section of sections) {
    parts.push('## ' + section);
    for (const entry of entries) {
      if (entry.section !== section) continue;
      parts.push('### ' + entry.name);
      if (entry.note) parts.push(entry.note.split('\n').map(line => literal(line) ? '\\' + line : line).join('\n'));
      parts.push(block(entry.content));
    }
  }
  return parts.join('\n\n') + '\n';
}

export function parseBackup(text: string) {
  const issues: BackupIssue[] = [];
  const entries: BackupEntry[] = [];
  const locations = new Map<BackupEntry, number>();
  const data: Backup = { entries, sourceRevision: '' };
  const result = { issues, data, locations };
  if (new TextEncoder().encode(text).length > backupLimit) {
    issues.push({ line: 1, code: 'limit' });
    return result;
  }
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  let i = 0;
  function issue(code: BackupIssue['code'], line = i + 1) {
    if (issues.length < 100) issues.push({ code, line });
  }
  function skip() {
    while (i < lines.length && !lines[i].trim()) i++;
  }
  function readBlock(): Record<string, unknown> | undefined {
    skip();
    if (lines[i] !== fence + 'json') {
      issue('structure');
      return;
    }
    const first = ++i;
    while (i < lines.length && lines[i] !== fence) i++;
    if (i === lines.length) {
      issue('structure', first);
      return;
    }
    const json = lines.slice(first, i++).join('\n');
    try {
      const value = parseStrictJson(json);
      if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
      issue('json', first + 1);
    } catch (error) {
      const match = error instanceof SyntaxError && /line (\d+) column (\d+)/.exec(error.message);
      if (match) issues.push({ code: 'json', line: first + Number(match[1]), column: Number(match[2]) });
      else issue('json', first + 1);
    }
  }
  if (lines[i++] !== '# Sing Sub') issue('structure', 1);
  const header = readBlock();
  if (header?.version !== 1 || typeof header.sourceRevision !== 'string' || !identifier.test(header.sourceRevision) ||
      Object.keys(header).some(key => !['version', 'sourceRevision', 'nodeOrder'].includes(key))) issue('version', 1);
  else {
    data.sourceRevision = header.sourceRevision;
    const order = header.nodeOrder;
    if (order !== undefined) {
      if (Array.isArray(order) && order.every(name => typeof name === 'string' && identifier.test(name)) &&
          new Set(order).size === order.length) data.nodeOrder = order;
      else issue('structure', 1);
    }
  }
  const found = new Set<Section>();
  const names = new Set<string>();
  let section: Section | undefined;
  while (i < lines.length && issues.length < 100) {
    skip();
    if (i >= lines.length) break;
    const line = i + 1;
    const heading = lines[i++];
    if (heading.startsWith('## ')) {
      section = sections.find(item => heading === '## ' + item);
      if (!section || found.has(section)) issue('structure', line);
      else found.add(section);
      continue;
    }
    const name = heading.slice(4);
    if (!section || !heading.startsWith('### ') || !identifier.test(name)) {
      issue('structure', line);
      continue;
    }
    const key = (section === 'Subscriptions' ? 'Nodes' : section) + '/' + name.toLowerCase();
    if (names.has(key)) issue('duplicate', line);
    names.add(key);
    skip();
    const note: string[] = [];
    while (i < lines.length && !/^\s*(?:#|`{3}|~{3})/.test(lines[i])) note.push(lines[i++]);
    while (note.length && !note.at(-1)?.trim()) note.pop();
    const content = readBlock();
    if (!content) continue;
    const entry = { section, name, content, note: note.map(value =>
      value.startsWith('\\') && literal(value.slice(1)) ? value.slice(1) : value).join('\n') };
    entries.push(entry);
    locations.set(entry, line);
    if (entries.length > 4096) { issue('limit'); break; }
  }
  if (found.size !== sections.length) issue('structure', lines.length);
  return result;
}
