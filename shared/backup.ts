import { parseStrictJson } from './strict-json.ts';

export const backupModules = ['configs', 'nodes', 'templates'] as const;
export type BackupModule = typeof backupModules[number];
export type Section = 'Configs' | 'Nodes' | 'Templates' | 'Subscriptions' | 'RemoteTemplates';
export function moduleOf(section: Section): BackupModule {
  return section === 'Configs' ? 'configs' : (section === 'Templates' || section === 'RemoteTemplates') ? 'templates' : 'nodes';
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
export interface BackupPreview {
  undoAt?: string;
  revision: string;
  stale: boolean;
  modules: readonly BackupModule[];
  changes: BackupChange[];
  unchanged: number;
  issues: BackupIssue[];
}

const identifier = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

export function formatBackup({ sourceRevision, modules = backupModules, entries }: Backup) {
  const output: Record<string, unknown> = { version: 3, sourceRevision };
  if (modules.length < backupModules.length) output.modules = modules;
  for (const kind of backupModules) {
    if (!modules.includes(kind)) continue;
    output[kind] = entries.filter(entry => moduleOf(entry.section) === kind).map(entry => ({
      ...(kind !== 'configs' ? { type: entry.section === 'Subscriptions' || entry.section === 'RemoteTemplates' ? 'remote' : 'local' } : {}),
      name: entry.name,
      ...(entry.note ? { note: entry.note } : {}),
      content: entry.content,
    }));
  }
  return JSON.stringify(output, null, 2) + '\n';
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
  function issue(code: BackupIssue['code'], line = 1, column?: number) {
    if (issues.length < 100) issues.push(column ? { code, line, column } : { code, line });
  }
  let raw: unknown;
  try { raw = parseStrictJson(text.replace(/^\uFEFF/, '')); }
  catch (error) {
    const match = error instanceof SyntaxError && /line (\d+) column (\d+)/.exec(error.message);
    if (match) issue('json', Number(match[1]), Number(match[2]));
    else issue('json', 1);
    return result;
  }
  if (!isObject(raw)) {
    issue('structure');
    return result;
  }
  result.version = typeof raw.version === 'number' ? raw.version : 0;
  if (raw.version !== 3 || typeof raw.sourceRevision !== 'string' || !identifier.test(raw.sourceRevision)) {
    issue('version');
    return result;
  }
  data.sourceRevision = raw.sourceRevision;
  if (raw.modules !== undefined) {
    if (!validModules(raw.modules) || raw.modules.length === backupModules.length) {
      issue('structure');
      return result;
    }
    data.modules = raw.modules;
  }
  const active = data.modules ?? backupModules;
  const allowedTop = new Set<string>(['version', 'sourceRevision', ...(data.modules ? ['modules'] : []), ...active]);
  if (Object.keys(raw).some(key => !allowedTop.has(key)) || active.some(kind => !Array.isArray(raw[kind]))) {
    issue('structure');
    return result;
  }
  const names = new Set<string>();
  for (const kind of active) {
    const list = raw[kind] as unknown[];
    const allowedKeys = kind === 'configs' ? ['name', 'note', 'content'] : ['type', 'name', 'note', 'content'];
    for (const item of list) {
      if (issues.length >= 100) break;
      if (!isObject(item) || Object.keys(item).some(key => !allowedKeys.includes(key))) {
        issue('structure');
        continue;
      }
      const { name, note = '', content, type } = item;
      if (typeof name !== 'string' || !identifier.test(name) || typeof note !== 'string' || !isObject(content)) {
        issue('structure');
        continue;
      }
      let section: Section;
      if (kind === 'nodes') {
        if (type !== 'local' && type !== 'remote') { issue('structure'); continue; }
        section = type === 'remote' ? 'Subscriptions' : 'Nodes';
      } else if (kind === 'templates') {
        if (type !== undefined && type !== 'local' && type !== 'remote') { issue('structure'); continue; }
        section = type === 'remote' ? 'RemoteTemplates' : 'Templates';
      } else section = 'Configs';
      const key = kind + '/' + name.toLowerCase();
      if (names.has(key)) issue('duplicate');
      names.add(key);
      const entry: BackupEntry = { section, name, note, content };
      entries.push(entry);
      locations.set(entry, 1);
      if (entries.length > 4096) { issue('limit'); break; }
    }
  }
  return result;
}
