import { z } from 'zod';
import { isPureAssetContent, nodeSetSchema, profileDefinitionSchema, MAX_AUTO_SUBSCRIPTIONS,
  type EntityMetadata, type JsonAsset, type RemoteSubscription, type WorkspaceSnapshot } from '../../shared';
import { backupModules, moduleOf, type BackupModule, type parseBackup, type Backup, type BackupEntry, type BackupPreview } from '../../shared/backup';
import { canonicalJson, canonicalPrettyJson } from '../domain/revisions/canonical-json';
import { buildProfileFromWorkspace } from '../lib/workspace-builder';
import { ProfileBuildValidationError } from '../lib/builder';
import { InvalidAssetMetadataError } from './errors/asset-errors';
import { profilePath, projectProfile } from '../lib/workspace-metadata';
import { convertSource, convertTemplateSource, type RemoteServices } from './commands/subscription/refresh';
import type { WorkspaceRead } from './ports/workspace-store';
import type { RemoteSource, RemoteStore } from './ports/remote-subscription';

const assetPath = (kind: string, name: string) => 'sing-sub/' + kind + '/' + name + '.json';
const nameOf = (path: string) => path.split('/').at(-1)!.replace(/\.json$/, '');
const entryKey = (entry: BackupEntry) => entry.section + '/' + entry.name;
const isRemoteEntry = (entry: BackupEntry) => entry.section === 'Subscriptions' || entry.section === 'RemoteTemplates';
const sourceSchema = z.strictObject({
  url: z.string().min(1).max(8192),
  userAgent: z.string().regex(/^[\x20-\x7e]{0,256}$/).optional(),
  tagPrefix: z.string().max(128).optional(),
  intervalHours: z.literal([0, 24, 72, 168]).default(24),
  inbounds: z.array(z.json()).optional(),
  extra: z.record(z.string(), z.json()).optional(),
});
const retainedSource = sourceSchema.omit({ url: true, userAgent: true });
const templateSourceSchema = z.strictObject({
  url: z.string().min(1).max(8192),
  userAgent: z.string().regex(/^[\x20-\x7e]{0,256}$/).optional(),
  intervalHours: z.literal([0, 24, 72, 168]).default(24),
});
const retainedTemplateSource = templateSourceSchema.omit({ url: true, userAgent: true });

function profile(entry: BackupEntry) {
  const { template = '', nodes = [], rules = [], inboundRules = [], ...unknown } = entry.content;
  if (Object.keys(unknown).length || typeof template !== 'string' || !Array.isArray(nodes) ||
      nodes.some(name => typeof name !== 'string') || nodes.length !== new Set(nodes).size) throw new Error('Invalid config');
  return profileDefinitionSchema.parse({
    name: entry.name, templateUrl: template && assetPath('templates', template),
    nodesPaths: nodes.map(name => assetPath('nodes', name)), rules, inboundRules,
  });
}

export async function exportBackup(snapshot: WorkspaceSnapshot, vault: RemoteStore | null,
  modules: readonly BackupModule[] = backupModules): Promise<Backup> {
  const entries: BackupEntry[] = [];
  if (modules.includes('configs')) for (const item of [...snapshot.profiles].sort((a, b) => a.order - b.order)) {
    entries.push({ section: 'Configs', name: item.name, note: item.note ?? '', content: {
      template: nameOf(item.templateUrl), nodes: item.nodesPaths.map(nameOf), rules: item.rules, inboundRules: item.inboundRules,
    } });
  }
  const entities = snapshot.metadata.entities;
  let cachedLoader: Promise<(path: string, id: string) => Promise<RemoteSource>> | undefined;
  const loadSource = (path: string, id: string) => {
    cachedLoader ??= vault!.sourceLoader(snapshot.workspaceId);
    return cachedLoader.then(loader => loader(path, id));
  };
  for (const kind of ['nodes', 'templates'] as const) {
    if (!modules.includes(kind)) continue;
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
      const source = vault ? await loadSource(asset.path, remote.bindingId) : undefined;
      if (kind === 'templates') {
        entries.push({ section: 'RemoteTemplates', name, note, content: {
          ...source, intervalHours: remote.intervalHours,
        } });
        continue;
      }
      const extra = { ...content };
      delete extra.outbounds;
      delete extra.inbounds;
      entries.push({ section: 'Subscriptions', name, note, content: {
        ...source, tagPrefix: remote.tagPrefix || undefined, intervalHours: remote.intervalHours,
        inbounds: content.inbounds, extra: Object.keys(extra).length ? extra : undefined,
      } });
    }
  }
  return { entries, sourceRevision: snapshot.revisionId, modules };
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

export async function prepareUndo(current: WorkspaceRead<WorkspaceSnapshot>, target: WorkspaceSnapshot,
  vault: RemoteStore, validateURL: (url: string) => unknown) {
  // Never resurrect a retired binding. Only a prefix change needs the live source.
  const original = await exportBackup(current.snapshot, null);
  const data = await exportBackup(target, null);
  const issues: BackupPreview['issues'] = [];
  const subscriptions = new Map(original.entries.filter(e => e.section === 'Subscriptions').map(e => [e.name, e]));
  for (const entry of data.entries) {
    if (!isRemoteEntry(entry)) continue;
    const kind = moduleOf(entry.section);
    const path = assetPath(kind, entry.name);
    const previous = target.metadata.entities[path].editor!.remoteSubscription!;
    const active = current.snapshot.metadata.entities[path]?.editor?.remoteSubscription;
    if (active?.bindingId !== previous.bindingId) {
      issues.push({ line: 0, node: entry.name, code: 'credential' });
    } else if (entry.section === 'Subscriptions' && (previous.tagPrefix ?? '') !== (active.tagPrefix ?? '')) {
      try {
        const source = await vault.source(current.workspaceId, path, active.bindingId);
        Object.assign(entry.content, source);
        Object.assign(subscriptions.get(entry.name)!.content, source);
      } catch { issues.push({ line: 0, node: entry.name, code: 'credential' }); }
    }
    if (issues.length >= 100) break;
  }
  const checked = compareBackup(original, { data, issues }, validateURL, current.snapshot, true);
  return { original, ...checked };
}

export function compareBackup(current: Backup,
  { issues, data }: Pick<ReturnType<typeof parseBackup>, 'issues' | 'data'>,
  validateURL: (url: string) => unknown, snapshot: Pick<WorkspaceSnapshot, 'profiles' | 'assets' | 'metadata'>, undo = false) {
  const unchanged = new Set<BackupEntry>();
  const modules = data.modules ?? backupModules;
  const preview: BackupPreview = {
    modules, revision: current.sourceRevision, stale: !undo && data.sourceRevision !== current.sourceRevision, changes: [], unchanged: 0, issues,
  };
  if (issues.length) return { preview, data, unchanged };
  const original = new Map(current.entries.map(entry => [entryKey(entry), entry]));
  const targets = new Set(data.entries.map(e => e.section === 'Configs' ? profilePath(e.name)
    : assetPath(moduleOf(e.section), e.name)));
  let automatic = 0;
  for (const kind of ['nodes', 'templates'] as const) {
    if (modules.includes(kind)) continue;
    for (const asset of Object.values(snapshot.assets[kind])) {
      targets.add(asset.path);
      if (snapshot.metadata.entities[asset.path]?.editor?.remoteSubscription?.intervalHours) automatic++;
    }
  }
  const missing = (item: { templateUrl: string; nodesPaths: string[] }) =>
    [item.templateUrl, ...item.nodesPaths].some(path => path && !targets.has(path));
  if (!modules.includes('configs')) {
    for (const item of snapshot.profiles) {
      if (issues.length >= 100) break;
      if (missing(item)) issues.push({ line: 0, profile: item.name, code: 'reference' });
    }
  }
  const line = undo ? 0 : 1;
  for (const entry of data.entries) {
    if (issues.length >= 100) break;
    try {
      if (entry.section === 'Configs') {
        const parsed = profile(entry);
        if (missing(parsed)) issues.push({ line, code: 'reference' });
        entry.content = { template: nameOf(parsed.templateUrl), nodes: parsed.nodesPaths.map(nameOf), rules: parsed.rules, inboundRules: parsed.inboundRules };
      } else if (entry.section === 'Subscriptions') {
        const source = undo && !('url' in entry.content) ? retainedSource.parse(entry.content) : sourceSchema.parse(entry.content);
        if ('url' in source && typeof source.url === 'string') validateURL(source.url);
        if (source.intervalHours && ++automatic > MAX_AUTO_SUBSCRIPTIONS) issues.push({ line, code: 'limit' });
        if (source.extra && ('outbounds' in source.extra || 'inbounds' in source.extra)) throw new Error();
        nodeSetSchema.parse({ ...source.extra, inbounds: source.inbounds });
        entry.content = source;
      } else if (entry.section === 'RemoteTemplates') {
        const source = undo && !('url' in entry.content) ? retainedTemplateSource.parse(entry.content) : templateSourceSchema.parse(entry.content);
        if ('url' in source && typeof source.url === 'string') validateURL(source.url);
        if (source.intervalHours && ++automatic > MAX_AUTO_SUBSCRIPTIONS) issues.push({ line, code: 'limit' });
        entry.content = source;
      } else {
        if (entry.section === 'Nodes') nodeSetSchema.parse(entry.content);
        if (!isPureAssetContent(entry.content as JsonAsset['content'])) throw new Error();
      }
    } catch { issues.push({ line, code: 'invalid' }); }
  }
  if (issues.length) return { preview, data, unchanged };
  for (const kind of modules) {
    const previous = current.entries.filter(entry => moduleOf(entry.section) === kind).map(entryKey);
    const next = data.entries.filter(entry => moduleOf(entry.section) === kind);
    const retained = new Set(next.map(entryKey));
    const oldRanks = new Map(previous.filter(key => retained.has(key)).map((key, i) => [key, i]));
    let rank = 0;
    for (const entry of next) {
      const key = entryKey(entry);
      const old = original.get(key);
      original.delete(key);
      if (old) rank++;
      const moved = old && oldRanks.get(key) !== rank - 1;
      if (old && canonicalJson(old) === canonicalJson(entry)) {
        unchanged.add(entry);
        if (!moved) { preview.unchanged++; continue; }
      }
      preview.changes.push({ section: entry.section, name: entry.name, action: old ? 'modify' : 'add',
        before: old && (moved ? '#' + (oldRanks.get(key)! + 1) + '\n' : '') + view(old),
        after: (moved ? '#' + rank + '\n' : '') + view(entry, old) });
    }
  }
  for (const old of original.values()) preview.changes.push({ section: old.section, name: old.name, action: 'delete', before: view(old) });
  return { preview, data, unchanged };
}

export async function restoreBackup(services: RemoteServices, current: WorkspaceRead<WorkspaceSnapshot>,
  { original, data, unchanged }: Awaited<ReturnType<typeof prepareUndo>>) {
  const { workspaceId, revision, headEtag, snapshot } = current;
  const vault = services.privateMetadataStore;
  const now = new Date().toISOString();
  const modules = data.modules ?? backupModules;
  const entities = { ...snapshot.metadata.entities };
  for (const entry of original.entries) delete entities[assetPath(moduleOf(entry.section), entry.name)];
  const next: WorkspaceSnapshot = { ...snapshot, previousRevisionId: revision, revisionId: crypto.randomUUID(), createdAt: now,
    profiles: modules.includes('configs') ? [] : snapshot.profiles,
    assets: {
      nodes: modules.includes('nodes') ? {} : snapshot.assets.nodes,
      templates: modules.includes('templates') ? {} : snapshot.assets.templates,
    }, metadata: { schemaVersion: 1, entities } };
  const prior = new Map(original.entries.filter(isRemoteEntry).map(e => [entryKey(e), e]));
  const staged: { path: string; id: string; source: RemoteSource }[] = [];
  const counts = { configs: 0, templates: 0, nodes: 0 };
  const pendingDownloads: Array<() => Promise<void>> = [];

  for (const entry of data.entries) {
    const kind = moduleOf(entry.section);
    const path = assetPath(kind, entry.name);
    const former = snapshot.metadata.entities[path];
    const order = counts[kind]++;
    const same = unchanged.has(entry);
    const meta: EntityMetadata = same ? { ...former, order } : { order, note: entry.note, updatedAt: now };
    entities[path] = meta;
    if (kind === 'configs') {
      if (!same) meta.createdAt = former?.createdAt ?? now;
      next.profiles.push(projectProfile(profile(entry), meta));
      continue;
    }
    if (same) {
      next.assets[kind][entry.name] = snapshot.assets[kind][entry.name];
      continue;
    }
    if (entry.section === 'Subscriptions') {
      const input = 'url' in entry.content ? sourceSchema.parse(entry.content) : undefined;
      const { tagPrefix, intervalHours, inbounds, extra } = input ?? retainedSource.parse(entry.content);
      const old = former?.editor?.remoteSubscription;
      const before = prior.get(entryKey(entry));
      const replace = !old || before?.content.url !== input?.url || before?.content.userAgent !== input?.userAgent;
      const rebuild = replace || (old?.tagPrefix ?? '') !== (tagPrefix ?? '');
      let config: RemoteSubscription;
      if (old && !replace) {
        config = { ...old, intervalHours, tagPrefix };
      } else {
        if (!input) throw new InvalidAssetMetadataError();
        config = { bindingId: crypto.randomUUID(), host: new URL(input.url).host, intervalHours, tagPrefix };
      }
      if (rebuild) {
        if (!input) throw new InvalidAssetMetadataError();
        const source = { url: input.url, userAgent: input.userAgent };
        if (replace) staged.push({ path, id: config.bindingId, source });
        pendingDownloads.push(async () => {
          const result = await convertSource(services.download, source, tagPrefix);
          Object.assign(config, result.stats, { lastUpdatedAt: now, lastStatus: 'ok', subscriptionInfo: result.subscriptionInfo });
          delete config.lastErrorCode;
          const content = nodeSetSchema.parse({ ...extra, ...(inbounds ? { inbounds } : {}), outbounds: result.outbounds }) as JsonAsset['content'];
          next.assets.nodes[entry.name] = { path, content };
        });
      } else {
        const outbounds = (snapshot.assets.nodes[entry.name].content as Record<string, unknown>).outbounds;
        const content = nodeSetSchema.parse({ ...extra, ...(inbounds ? { inbounds } : {}), outbounds }) as JsonAsset['content'];
        next.assets.nodes[entry.name] = { path, content };
      }
      meta.editor = { remoteSubscription: config };
      continue;
    }
    if (entry.section === 'RemoteTemplates') {
      const input = 'url' in entry.content ? templateSourceSchema.parse(entry.content) : undefined;
      const { intervalHours } = input ?? retainedTemplateSource.parse(entry.content);
      const old = former?.editor?.remoteSubscription;
      const before = prior.get(entryKey(entry));
      const replace = !old || before?.content.url !== input?.url || before?.content.userAgent !== input?.userAgent;
      let config: RemoteSubscription;
      if (old && !replace) {
        config = {
          bindingId: old.bindingId,
          host: old.host,
          intervalHours,
          ...(old.lastUpdatedAt ? { lastUpdatedAt: old.lastUpdatedAt } : {}),
          ...(old.lastStatus ? { lastStatus: old.lastStatus } : {}),
          ...(old.lastErrorCode ? { lastErrorCode: old.lastErrorCode } : {}),
        };
        next.assets.templates[entry.name] = { path, content: snapshot.assets.templates[entry.name].content };
      } else {
        if (!input) throw new InvalidAssetMetadataError();
        config = { bindingId: crypto.randomUUID(), host: new URL(input.url).host, intervalHours };
        const source = { url: input.url, userAgent: input.userAgent };
        staged.push({ path, id: config.bindingId, source });
        pendingDownloads.push(async () => {
          const result = await convertTemplateSource(services.download, source);
          config.lastUpdatedAt = now;
          config.lastStatus = 'ok';
          next.assets.templates[entry.name] = { path, content: result.content as JsonAsset['content'] };
        });
      }
      meta.editor = { remoteSubscription: config };
      continue;
    }
    next.assets[kind][entry.name] = { path, content: entry.content as JsonAsset['content'] };
  }
  if (pendingDownloads.length) {
    const queue = pendingDownloads.values();
    let firstError: unknown;
    let failed = false;
    await Promise.all(Array.from({ length: Math.min(4, pendingDownloads.length) }, async () => {
      while (!failed) {
        const nextTask = queue.next();
        if (nextTask.done) return;
        try { await nextTask.value(); }
        catch (error) {
          failed = true;
          firstError = error;
        }
      }
    }));
    if (failed) throw firstError;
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
    try {
      const latest = await services.workspaceStore.read(workspaceId);
      for (const item of staged) {
        if (latest.snapshot.metadata.entities[item.path]?.editor?.remoteSubscription?.bindingId !== item.id) {
          await vault.discard(workspaceId, item.path, item.id);
        }
      }
    } catch {
      // Preserve original publish/stage error.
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
