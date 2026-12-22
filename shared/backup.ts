import { parseStrictJson } from './strict-json.ts';

export const backupModules = ['configs', 'nodes', 'templates'] as const;
export type BackupModule = typeof backupModules[number];
const headings = { configs: 'Configs', nodes: 'Nodes', templates: 'Templates' } as const;
export type Section = typeof headings[BackupModule] | 'Subscriptions';
export function moduleOf(section: Section): BackupModule {
  return section === 'Configs' ? 'configs' : section === 'Templates' ? 'templates' : 'nodes';
}
export function validModules(value: unknown): value is BackupModule[] {
  return Array.isArray(value) && value.length > 0 && value.every(item => backupModules.includes(item)) &&
    new Set(value).size === value.length;
}
export interface BackupEntry {
  section: Section;
  name: string;
  note: string;
  content: Record<string, unknown>;
}
export interface Backup {
  sourceRevision: string;
  modules?: readonly BackupModule[];
  entries: BackupEntry[];
}
export const backupLimit = 8 * 1024 * 1024;
export type BackupIssue = { line: number; profile?: string; node?: string; column?: number; code: 'credential' | 'structure' | 'json' | 'duplicate' | 'limit' | 'version' | 'invalid' | 'reference' };
export type BackupChange = { name: string; section: Section; action: 'add' | 'modify' | 'delete'; before?: string; after?: string };
export interface BackupStatus {
  undoAt?: string;
  exportedAt?: string;
  current?: boolean;
  unavailable?: boolean;
}
export interface BackupPreview {
  undoAt?: string;
  revision: string;
  stale: boolean;
  modules: readonly BackupModule[];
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

export function formatBackup({ sourceRevision, modules = backupModules, entries }: Backup) {
  const parts = ['# Sing Sub', block({ version: 2, sourceRevision,
    modules: modules.length === backupModules.length ? undefined : modules })];
  for (const kind of backupModules) {
    if (!modules.includes(kind)) continue;
    parts.push('## ' + headings[kind]);
    for (const entry of entries) {
      if (moduleOf(entry.section) !== kind) continue;
      const prefix = kind !== 'nodes' ? '' : entry.section === 'Subscriptions' ? 'Remote: ' : 'Local: ';
      parts.push('### ' + prefix + entry.name);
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
  const result = { issues, data, locations, version: 0 };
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
  if (!header || typeof header.sourceRevision !== 'string' || !identifier.test(header.sourceRevision)) {
    issue('version', 1);
    return result;
  }
  data.sourceRevision = header.sourceRevision;
  result.version = typeof header.version === 'number' ? header.version : 0;
  // TEMP-COMPAT[B4-02][remove-before=3.2.0] Read v1 headers until backup migration is verified.
  const legacy = header.version === 1;
  let ranks: Map<string, number> | undefined;
  if (legacy) {
    if (Object.keys(header).some(key => !['version', 'sourceRevision', 'nodeOrder'].includes(key))) issue('version', 1);
    const { nodeOrder: order = [] } = header;
    if (Array.isArray(order) && order.every(name => typeof name === 'string' && identifier.test(name)) &&
        new Set(order).size === order.length) ranks = new Map(order.map((name, index) => [name, index]));
    else issue('structure', 1);
  } else if (header.version !== 2 || Object.keys(header).some(key => !['version', 'sourceRevision', 'modules'].includes(key))) {
    issue('version', 1);
    return result;
  } else if (header.modules !== undefined) {
    if (!validModules(header.modules) || header.modules.length === backupModules.length) issue('structure', 1);
    else data.modules = header.modules;
  }
  // TEMP-COMPAT[B4-02][remove-before=3.2.0] Require all four v1 sections until migration is verified.
  const sections: Section[] = legacy ? ['Configs', 'Subscriptions', 'Nodes', 'Templates']
    : (data.modules ?? backupModules).map(kind => headings[kind]);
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
    let name = heading.slice(4);
    let type = section;
    // TEMP-COMPAT[B4-02][remove-before=3.2.0] Only v1 nodes omit type prefixes until migration is verified.
    if (section === 'Nodes' && !legacy) {
      const node = /^(Remote|Local): (.+)$/.exec(name);
      if (!node) { issue('structure', line); continue; }
      type = node[1] === 'Remote' ? 'Subscriptions' : 'Nodes';
      name = node[2];
    }
    if (!type || !heading.startsWith('### ') || !identifier.test(name)) {
      issue('structure', line);
      continue;
    }
    const key = moduleOf(type) + '/' + name.toLowerCase();
    if (names.has(key)) issue('duplicate', line);
    names.add(key);
    skip();
    const note: string[] = [];
    while (i < lines.length && !/^\s*(?:#|`{3}|~{3})/.test(lines[i])) note.push(lines[i++]);
    while (note.length && !note.at(-1)?.trim()) note.pop();
    const content = readBlock();
    if (!content) continue;
    const entry = { section: type, name, content, note: note.map(value =>
      value.startsWith('\\') && literal(value.slice(1)) ? value.slice(1) : value).join('\n') };
    entries.push(entry);
    locations.set(entry, line);
    if (entries.length > 4096) { issue('limit'); break; }
  }
  if (found.size !== sections.length) issue('structure', lines.length);
  // TEMP-COMPAT[B4-02][remove-before=3.2.0] Recover v1 mixed order until migration is verified.
  if (legacy) {
    const rank = (entry: BackupEntry) => ranks?.get(entry.name) ?? (entry.section === 'Subscriptions' ? Number.MAX_SAFE_INTEGER : Infinity);
    entries.sort((a, b) => moduleOf(a.section) === 'nodes' && moduleOf(b.section) === 'nodes'
      ? rank(a) - rank(b) : sections.indexOf(a.section) - sections.indexOf(b.section));
  }
  return result;
}
