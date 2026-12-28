// TEMP-COMPAT[B3-15][remove-before=3.2.0] Beta migration only. Remove after verified v6 cutover.
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { syncManifestSchema } from '../shared/schemas/sync-manifest.schema.ts';
import { formatBackup, parseBackup } from '../shared/backup.ts';
import { parseStrictJson } from '../shared/strict-json.ts';

export async function convertV4(directory, asLocal = false) {
  const root = await realpath(directory);
  async function load(relative) {
    const path = await realpath(resolve(root, relative));
    if (!path.startsWith(root + sep)) throw new Error('File outside the backup directory');
    return z.record(z.string(), z.unknown()).parse(parseStrictJson(await readFile(path, 'utf8')));
  }
  const manifest = syncManifestSchema.parse(await load('manifest.json'));
  const metadata = await load('metadata.json');
  const entities = z.record(z.string(), z.object({
    note: z.string().optional(), order: z.int().nonnegative().optional(),
    editor: z.object({ remoteSubscription: z.object({}).optional() }).optional(),
  })).parse(metadata.entities);
  if (metadata.schemaVersion !== 1) throw new Error('Unknown metadata version');
  const files = manifest.files.filter(item => item.path !== 'sing-sub/metadata.json');
  if (Object.keys(entities).length !== files.length || files.some(file => !entities[file.path])) {
    throw new Error('Incomplete v4 metadata');
  }
  const order = file => entities[file.path].order ?? Infinity;
  files.sort((a, b) => order(a) - order(b));
  /** @type {import('../shared/backup.ts').BackupEntry[]} */
  const entries = [];
  for (const { path } of files) {
    const { note = '', editor } = entities[path];
    if (editor?.remoteSubscription && !asLocal) {
      throw new Error('Missing subscription URLs. Use --as-local to retain the downloaded nodes without automatic refresh.');
    }
    const [, kind, file] = path.split('/');
    const name = file.slice(0, -5);
    const body = await load(kind + '/' + file);
    if (kind === 'configs') {
      if (body.name !== name) throw new Error('Profile name mismatch');
      const { templateUrl, nodesPaths, rules, inboundRules } = body;
      const resource = (value, type) => {
        if (typeof value !== 'string' || !value.startsWith('sing-sub/' + type + '/') || !entities[value]) throw new Error('Missing reference');
        return value.split('/')[2].slice(0, -5);
      };
      entries.push({ section: 'Configs', name, note, content: {
        template: templateUrl ? resource(templateUrl, 'templates') : '',
        nodes: z.array(z.string()).parse(nodesPaths).map(value => resource(value, 'nodes')), rules, inboundRules,
      } });
    } else entries.push({ section: kind === 'nodes' ? 'Nodes' : 'Templates', name, note, content: body });
  }
  const text = formatBackup({ sourceRevision: manifest.workspaceRevision, entries });
  if (parseBackup(text).issues.length) throw new Error('Invalid converted backup');
  return text;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const text = await convertV4(process.argv[2], process.argv.includes('--as-local'));
    await writeFile('sing-sub.json', text, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    console.error(error instanceof Error && error.message.startsWith('Missing subscription URLs')
      ? error.message : 'Cannot convert. Check the v4 directory, manifest, metadata and output path.');
    process.exitCode = 1;
  }
}
