import {
  workspaceSnapshotSchema, isPureAssetContent, workspaceMetadataSchema,
  type CurrentWorkspaceSnapshot, type EntityMetadata, type JsonAsset, type Profile,
  type ProfileDefinition, type WorkspaceMetadata, type WorkspaceSnapshot,
} from '../../shared';
import { InvalidAssetMetadataError } from '../application/errors/asset-errors';

// TEMP-COMPAT[B3-15][remove-before=3.2.0] Beta migration only. Remove after verified v6 cutover.
function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

// Only mutate freshly decoded storage documents, never business JSON.
export function stripRetiredMetadata(metadata: unknown) {
  if (!isRecord(metadata) || !isRecord(metadata.entities)) return metadata;
  for (const [path, entry] of Object.entries(metadata.entities)) {
    if (!isRecord(entry)) continue;
    if (path.startsWith('sing-sub/templates/')) delete entry.display;
    if (isRecord(entry.editor) && 'annotations' in entry.editor) {
      delete entry.editor.annotations;
      if (!Object.keys(entry.editor).length) delete entry.editor;
    }
  }
  return metadata;
}

export function profilePath(name: string): string { return `sing-sub/configs/${name}.json`; }
export function pureProfile(profile: Profile | ProfileDefinition): ProfileDefinition {
  // Destructure only known management fields; preserve business field order.
  const definition: Partial<Profile> = { ...profile, nodesPaths: [...new Set(profile.nodesPaths)] };
  for (const key of ['note', 'order', 'created_at', 'updated_at'] as const) delete definition[key];
  return definition as ProfileDefinition;
}
function timestamp(value: number | undefined, previous?: string): string | undefined {
  if (value === undefined) return undefined;
  if (!Number.isFinite(value) || !Number.isFinite(new Date(value).getTime())) throw new Error('Invalid profile timestamp');
  if (previous !== undefined && Date.parse(previous) === value) return previous;
  return new Date(value).toISOString();
}
export function projectProfile(definition: ProfileDefinition, metadata: EntityMetadata = {}): Profile {
  return { ...pureProfile(definition), ...(metadata.note !== undefined ? { note: metadata.note } : {}),
    order: metadata.order ?? 0,
    ...(metadata.createdAt ? { created_at: Date.parse(metadata.createdAt) } : {}),
    ...(metadata.updatedAt ? { updated_at: Date.parse(metadata.updatedAt) } : {}),
  };
}
export function splitAsset({ path, content, note, updatedAt }: JsonAsset, previous: EntityMetadata = {}) {
  if (!isPureAssetContent(content)) throw new Error('Management fields belong in metadata');
  const metadata = { ...previous };
  if (note !== undefined) metadata.note = note;
  if (updatedAt) metadata.updatedAt = updatedAt;
  return { asset: { path, content }, metadata };
}

export function separateWorkspace(source: Pick<WorkspaceSnapshot, 'profiles' | 'assets' | 'metadata'>): {
  profiles: ProfileDefinition[]; assets: CurrentWorkspaceSnapshot['assets']; metadata: WorkspaceMetadata;
} {
  const metadata: WorkspaceMetadata = { schemaVersion: 1, entities: {} };
  const profiles = source.profiles.map(profile => {
    const path = profilePath(profile.name);
    const previous = source.metadata?.entities[path] ?? {};
    metadata.entities[path] = { ...previous,
      ...(profile.note !== undefined ? { note: profile.note } : {}),
      // A projected Profile defaults a missing order to zero for display only.
      ...(source.metadata?.entities[path] ? {} : { order: profile.order }),
      ...(profile.created_at !== undefined ? { createdAt: timestamp(profile.created_at, previous.createdAt) } : {}),
      ...(profile.updated_at !== undefined ? { updatedAt: timestamp(profile.updated_at, previous.updatedAt) } : {}),
    };
    return pureProfile(profile);
  });
  const assets: CurrentWorkspaceSnapshot['assets'] = { nodes: {}, templates: {} };
  for (const kind of ['nodes', 'templates'] as const) {
    for (const [id, asset] of Object.entries(source.assets[kind])) {
      const split = splitAsset(asset, source.metadata?.entities[asset.path]);
      assets[kind][id] = split.asset;
      metadata.entities[asset.path] = split.metadata;
    }
  }
  return { profiles, assets, metadata };
}
export function persistCurrentWorkspace(source: WorkspaceSnapshot): CurrentWorkspaceSnapshot {
  const result = { ...source, ...separateWorkspace(source) };
  workspaceSnapshotSchema.parse(result);
  return result;
}

export function projectWorkspace(source: CurrentWorkspaceSnapshot): WorkspaceSnapshot {
  const profiles = source.profiles.map(profile => projectProfile(profile, source.metadata.entities[profilePath(profile.name)]));
  const assets = Object.fromEntries(Object.entries(source.assets).map(([kind, collection]) => [kind, Object.fromEntries(Object.entries(collection).map(([id, asset]) => [id, { ...asset }]))])) as WorkspaceSnapshot['assets'];
  for (const collection of Object.values(assets)) for (const asset of Object.values(collection)) {
    const metadata = source.metadata.entities[asset.path] ?? {};
    if (metadata.note !== undefined) asset.note = metadata.note;
    if (metadata.updatedAt) asset.updatedAt = metadata.updatedAt;
  }
  return { ...source, profiles, assets };
}
export function nextOrder(snapshot: WorkspaceSnapshot, kind: string): number {
  const values = Object.entries(snapshot.metadata?.entities ?? {}).filter(([path]) => path.startsWith(`sing-sub/${kind}/`));
  let last = Math.max(-1, ...values.map(([, metadata]) => metadata.order ?? -1));
  values.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  for (const [, metadata] of values) if (metadata.order === undefined) metadata.order = ++last;
  return last + 1;
}
export function editableMetadata(metadata: EntityMetadata): unknown {
  return { note: metadata.note ?? '', editor: metadata.editor };
}
export function updateAssetMetadata(snapshot: WorkspaceSnapshot, incoming: JsonAsset, previous: JsonAsset | undefined,
  edit: EntityMetadata | undefined, now: string): JsonAsset {
  const path = incoming.path;
  const previousPath = previous?.path ?? path;
  const metadata = snapshot.metadata;
  const previousMeta = metadata.entities[previousPath] ?? {};
  let split: ReturnType<typeof splitAsset>;
  try {
    split = splitAsset(incoming, { ...previousMeta, ...edit });
    workspaceMetadataSchema.parse({ schemaVersion: 1, entities: { [path]: split.metadata } });
  } catch {
    throw new InvalidAssetMetadataError();
  }
  const changed = !previous || path !== previousPath || JSON.stringify(previous.content) !== JSON.stringify(split.asset.content) ||
    JSON.stringify(editableMetadata(previousMeta)) !== JSON.stringify(editableMetadata(split.metadata));
  if (changed) split.metadata.updatedAt = now;
  else if (previousMeta.updatedAt) split.metadata.updatedAt = previousMeta.updatedAt;
  else delete split.metadata.updatedAt;
  split.metadata.order ??= nextOrder(snapshot, path.split('/')[1]);
  delete metadata.entities[previousPath];
  metadata.entities[path] = split.metadata;
  return { ...split.asset, ...(split.metadata.note !== undefined ? { note: split.metadata.note } : {}),
    ...(split.metadata.updatedAt ? { updatedAt: split.metadata.updatedAt } : {}) };
}
