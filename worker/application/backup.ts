import { z } from 'zod';
import { isPureAssetContent, nodeSetSchema, profileDefinitionSchema, MAX_AUTO_SUBSCRIPTIONS,
  type EntityMetadata, type JsonAsset, type RemoteSubscription, type WorkspaceSnapshot } from '../../shared';
import { parseBackup, type Backup, type BackupEntry, type BackupPreview } from '../../shared/backup';
import { canonicalJson, canonicalPrettyJson } from '../domain/revisions/canonical-json';
import { buildProfileFromWorkspace } from '../lib/workspace-builder';
import { ProfileBuildValidationError } from '../lib/builder';
import { InvalidAssetMetadataError } from './errors/asset-errors';
import { profilePath, projectProfile } from '../lib/workspace-metadata';
import { convertSource, type RemoteServices } from './commands/subscription/refresh';
import type { WorkspaceRead } from './ports/workspace-store';
import type { RemoteSource, RemoteStore } from './ports/remote-subscription';

const assetPath = (kind: string, name: string) => 'sing-sub/' + kind + '/' + name + '.json';
const nameOf = (path: string) => path.split('/').at(-1)!.replace(/\.json$/, '');
const entryKey = (entry: BackupEntry) => entry.section + '/' + entry.name;
const sourceSchema = z.strictObject({
  url: z.string().min(1).max(8192),
  userAgent: z.string().regex(/^[\x20-\x7e]{0,256}$/).optional(),
  tagPrefix: z.string().max(128).optional(),
  intervalHours: z.literal([0, 24, 72, 168]).default(24),
  inbounds: z.array(z.json()).optional(),
  extra: z.record(z.string(), z.json()).optional(),
});
function profile(entry: BackupEntry) {
  const { template = '', nodes = [], rules = [], inboundRules = [], ...unknown } = entry.content;
  if (Object.keys(unknown).length || typeof template !== 'string' || !Array.isArray(nodes) ||
      nodes.some(name => typeof name !== 'string') || nodes.length !== new Set(nodes).size) throw new Error('Invalid config');
  return profileDefinitionSchema.parse({
    name: entry.name, templateUrl: template && assetPath('templates', template),
    nodesPaths: nodes.map(name => assetPath('nodes', name)), rules, inboundRules,
  });
}

function nodesInOrder(data: Backup) {
  const entries = data.entries.filter(e => e.section === 'Subscriptions' || e.section === 'Nodes');
  const rank = new Map(data.nodeOrder?.map((name, i) => [name, i]));
  return entries.sort((a, b) => (rank.get(a.name) ?? Infinity) - (rank.get(b.name) ?? Infinity));
}

export async function exportBackup(snapshot: WorkspaceSnapshot, vault: RemoteStore): Promise<Backup> {
  const entries: BackupEntry[] = [];
  for (const item of [...snapshot.profiles].sort((a, b) => a.order - b.order)) {
    entries.push({ section: 'Configs', name: item.name, note: item.note ?? '', content: {
      template: nameOf(item.templateUrl), nodes: item.nodesPaths.map(nameOf), rules: item.rules, inboundRules: item.inboundRules,
    } });
  }
  const data: Backup = { entries, sourceRevision: snapshot.revisionId };
  const entities = snapshot.metadata.entities;
  for (const kind of ['nodes', 'templates'] as const) {
    const assets = Object.values(snapshot.assets[kind]).sort((a, b) =>
      (entities[a.path].order ?? Infinity) - (entities[b.path].order ?? Infinity) || (a.path < b.path ? -1 : 1));
    for (const asset of assets) {
      const { editor, note = '' } = entities[asset.path];
      const name = nameOf(asset.path);
      const remote = editor?.remoteSubscription;
      const content = asset.content as Record<string, unknown>;
      if (!remote) {
        entries.push({ section: kind === 'nodes' ? 'Nodes' : 'Templates', name, note, content });
        continue;
      }
      const source = await vault.source(snapshot.workspaceId, asset.path, remote.bindingId);
      const extra = { ...content };
      delete extra.outbounds;
      delete extra.inbounds;
      entries.push({ section: 'Subscriptions', name, note, content: {
        ...source, tagPrefix: remote.tagPrefix || undefined, intervalHours: remote.intervalHours,
        inbounds: content.inbounds, extra: Object.keys(extra).length ? extra : undefined,
      } });
    }
    if (kind === 'nodes') {
      const firstLocal = entries.findIndex(e => e.section === 'Nodes');
      if (firstLocal >= 0 && entries.slice(firstLocal).some(e => e.section === 'Subscriptions')) {
        data.nodeOrder = assets.map(asset => nameOf(asset.path));
      }
    }
  }
  return data;
}

function normalize(entry: BackupEntry) {
  return JSON.parse(canonicalJson(entry)) as BackupEntry;
}

function view(entry: BackupEntry, other?: BackupEntry) {
  const redact = (value: unknown, previous: unknown, key: string): unknown => {
    if (value == null) return value;
    if (/url|agent|secret|password|passwd|uuid|token|key|auth|cookie|credential|headers|private|^id$|^psk$|^user$|username|certificate|short_id|^pass$|^psw$|^psks$/i.test(key)) {
      return previous !== undefined && canonicalJson(value) !== canonicalJson(previous) ? '•••• *' : '••••';
    }
    if (Array.isArray(value)) return value.map((item, i) => redact(item, Array.isArray(previous) ? previous[i] : undefined, ''));
    if (typeof value !== 'object') return typeof value === 'string' && value.includes('://') ? '••••' : value;
    return Object.fromEntries(Object.entries(value).map(([field, item]) =>
      [field, redact(item, (previous as Record<string, unknown> | undefined)?.[field], field)]));
  };
  return canonicalPrettyJson(redact({ note: entry.note, ...entry.content }, other && { note: other.note, ...other.content }, ''));
}

function ordered(data: Backup) {
  return [...data.entries.filter(e => e.section === 'Configs'), ...nodesInOrder(data),
    ...data.entries.filter(e => e.section === 'Templates')];
}

export function compareBackup(current: Backup, text: string, validateURL: (url: string) => unknown) {
  const { issues, data, locations } = parseBackup(text);
  const preview: BackupPreview = {
    revision: current.sourceRevision, stale: data.sourceRevision !== current.sourceRevision, changes: [], unchanged: 0, issues,
  };
  const original = new Map(current.entries.map(entry => [entryKey(entry), normalize(entry)]));
  const targets = new Set(data.entries.map(e => e.section === 'Configs' ? profilePath(e.name)
    : assetPath(e.section === 'Templates' ? 'templates' : 'nodes', e.name)));
  let automatic = 0;
  for (const entry of data.entries) {
    const line = locations.get(entry)!;
    try {
      if (entry.section === 'Configs') {
        const parsed = profile(entry);
        if ([parsed.templateUrl, ...parsed.nodesPaths].some(path => path && !targets.has(path))) issues.push({ line, code: 'reference' });
        entry.content = { template: nameOf(parsed.templateUrl), nodes: parsed.nodesPaths.map(nameOf), rules: parsed.rules, inboundRules: parsed.inboundRules };
      } else if (entry.section === 'Subscriptions') {
        const source = sourceSchema.parse(entry.content);
        validateURL(source.url);
        if (source.intervalHours && ++automatic > MAX_AUTO_SUBSCRIPTIONS) issues.push({ line, code: 'limit' });
        if (source.extra && ('outbounds' in source.extra || 'inbounds' in source.extra)) throw new Error();
        nodeSetSchema.parse({ ...source.extra, inbounds: source.inbounds });
        entry.content = source;
      } else {
        if (entry.section === 'Nodes') nodeSetSchema.parse(entry.content);
        if (!isPureAssetContent(entry.content as JsonAsset['content'])) throw new Error();
      }
    } catch { issues.push({ line, code: 'invalid' }); }
  }
  const previous = ordered(current).map(entryKey);
  const next = ordered(data);
  if (!issues.length) {
    const retained = new Set(next.map(entryKey));
    const oldRanks = new Map(previous.filter(key => retained.has(key)).map((key, i) => [key, i]));
    let rank = 0;
    for (const entry of next) {
      const key = entryKey(entry);
      const old = original.get(key);
      original.delete(key);
      if (old) rank++;
      const moved = old && oldRanks.get(key) !== rank - 1;
      if (!moved && old && canonicalJson(old) === canonicalJson(entry)) { preview.unchanged++; continue; }
      preview.changes.push({ section: entry.section, name: entry.name, action: old ? 'modify' : 'add',
        before: old && (moved ? '#' + (oldRanks.get(key)! + 1) + '\n' : '') + view(old),
        after: (moved ? '#' + rank + '\n' : '') + view(entry, old) });
    }
    for (const old of original.values()) preview.changes.push({ section: old.section, name: old.name, action: 'delete', before: view(old) });
  }
  return { preview, data };
}

export async function restoreBackup(services: RemoteServices, current: WorkspaceRead<WorkspaceSnapshot>, original: Backup, data: Backup) {
  const { workspaceId, revision, headEtag, snapshot } = current;
  const vault = services.privateMetadataStore;
  const now = new Date().toISOString();
  const next: WorkspaceSnapshot = { ...snapshot, previousRevisionId: revision, revisionId: crypto.randomUUID(), createdAt: now,
    profiles: [], assets: { nodes: {}, templates: {} }, metadata: { schemaVersion: 1, entities: {} } };
  const prior = new Map(original.entries.map(e => [entryKey(e), e]));
  const staged: { path: string; id: string; source: RemoteSource }[] = [];
  const counts = { configs: 0, templates: 0, nodes: 0 };
  for (const entry of ordered(data)) {
    const kind = entry.section === 'Configs' ? 'configs' : entry.section === 'Templates' ? 'templates' : 'nodes';
    const path = assetPath(kind, entry.name);
    const former = snapshot.metadata.entities[path];
    const before = prior.get(entryKey(entry));
    const changed = !before || canonicalJson(before) !== canonicalJson(entry);
    const meta: EntityMetadata = { order: counts[kind]++, note: entry.note, updatedAt: changed ? now : former?.updatedAt };
    next.metadata.entities[path] = meta;
    if (kind === 'configs') {
      meta.createdAt = former?.createdAt ?? now;
      next.profiles.push(projectProfile(profile(entry), meta));
      continue;
    }
    let content = entry.content as JsonAsset['content'];
    if (entry.section === 'Subscriptions') {
      const { url, userAgent, tagPrefix, intervalHours, inbounds, extra } = sourceSchema.parse(entry.content);
      const old = former?.editor?.remoteSubscription;
      const replace = !old || before?.content.url !== url || before?.content.userAgent !== userAgent;
      const bindingId = replace ? crypto.randomUUID() : old.bindingId;
      const source = { url, userAgent };
      if (replace) staged.push({ path, id: bindingId, source });
      const config: RemoteSubscription = { ...old, bindingId, host: new URL(url).host, intervalHours,
        tagPrefix };
      let outbounds: unknown;
      if (replace || (old.tagPrefix ?? '') !== (tagPrefix ?? '')) {
        const result = await convertSource(services.download, source, tagPrefix);
        outbounds = result.outbounds;
        Object.assign(config, result.stats, { lastUpdatedAt: now, lastStatus: 'ok', subscriptionInfo: result.subscriptionInfo });
        delete config.lastErrorCode;
      } else {
        outbounds = (snapshot.assets.nodes[entry.name].content as Record<string, unknown>).outbounds;
      }
      content = nodeSetSchema.parse({ ...extra, ...(inbounds ? { inbounds } : {}), outbounds }) as JsonAsset['content'];
      meta.editor = { remoteSubscription: config };
    }
    next.assets[kind][entry.name] = { path, content };
  }
  for (const item of next.profiles) {
    if (!item.templateUrl) continue;
    try { await buildProfileFromWorkspace(item, next); }
    catch (error) {
      if (error instanceof ProfileBuildValidationError) throw new InvalidAssetMetadataError();
      throw error;
    }
  }
  try {
    for (const item of staged) await vault.stage(workspaceId, item.path, item.id, item.source);
    await services.workspaceStore.publish({ workspaceId, expectedRevision: revision, expectedHeadEtag: headEtag, snapshot: next });
  } catch (error) {
    const latest = await services.workspaceStore.read(workspaceId);
    for (const item of staged) {
      if (latest.snapshot.metadata.entities[item.path]?.editor?.remoteSubscription?.bindingId !== item.id) {
        await vault.discard(workspaceId, item.path, item.id);
      }
    }
    throw error;
  }
  for (const [path, metadata] of Object.entries(snapshot.metadata.entities)) {
    const old = metadata.editor?.remoteSubscription;
    if (old && old.bindingId !== next.metadata.entities[path]?.editor?.remoteSubscription?.bindingId) {
      await vault.discard(workspaceId, path, old.bindingId);
    }
  }
  return next.revisionId;
}
