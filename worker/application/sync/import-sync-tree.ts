import {
  jsonAssetSchema,
  profileSchema, profileDefinitionSchema, portableMetadataSchema,
  type WorkspaceMetadata, type PortableMetadata,
  type JsonAsset,
  type Profile,
  type WorkspaceSnapshot,
} from '../../../shared';
import { parseSyncPath, SYNC_METADATA_PATH, SYNC_MANIFEST_PATH, type SyncFile } from '../../domain/sync/sync-path';
import { normalizeWorkspace, projectProfile, splitAsset } from '../../lib/workspace-metadata';
import { parseStrictJson } from '../../lib/strict-json';
import { canonicalPrettyJson, compareCodePoints, orderedPrettyJson, sha256Hex, type KeyOrder } from '../../domain/revisions/canonical-json';
import { hashSyncFiles } from './export-workspace';

const MAX_SYNC_FILES = 200;
const MAX_SYNC_FILE_BYTES = 4 * 1024 * 1024;
const MAX_SYNC_TOTAL_BYTES = 32 * 1024 * 1024;
const encoder = new TextEncoder();

export type SyncTreeValidationCode =
  | 'TOO_MANY_FILES'
  | 'SOURCE_TOO_LARGE'
  | 'UNSUPPORTED_PATH'
  | 'DUPLICATE_PATH'
  | 'INVALID_JSON'
  | 'INVALID_SCHEMA'
  | 'NAME_MISMATCH'
  | 'MISSING_REFERENCE';

export class SyncTreeValidationError extends Error {
  readonly issues: Array<{ path: string; reason: SyncTreeValidationCode }>;

  constructor(
    readonly code: SyncTreeValidationCode,
    readonly path: string,
    message: string,
    issues?: Array<{ path: string; reason: SyncTreeValidationCode }>,
  ) {
    super(message);
    this.name = 'SyncTreeValidationError';
    this.issues = issues ?? [{ path, reason: code }];
  }
}

export interface ImportedSyncTree {
  profiles: Profile[];
  metadata: WorkspaceMetadata;
  formatVersion: 2 | 3 | 4;
  needsFormatUpgrade: boolean;
  warnings: string[];
  assets: WorkspaceSnapshot['assets'];
  files: SyncFile[];
  contentHash: string;
  serializedHash: string;
}

function noteFromJson(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const metadata = record._sing_sub;
  if (metadata && typeof metadata === 'object' && !Array.isArray(metadata) &&
      typeof (metadata as Record<string, unknown>).note === 'string') {
    return (metadata as Record<string, unknown>).note as string;
  }
  return typeof record.note === 'string' ? record.note : undefined;
}

function parseJson(file: SyncFile): unknown {
  try {
    return parseStrictJson(file.content);
  } catch {
    throw new SyncTreeValidationError('INVALID_JSON', file.path, 'Sync file is not valid JSON');
  }
}

export async function importSyncTree(input: SyncFile[], options: {
  requireMetadata?: boolean; manifestContent?: string; compare?: KeyOrder;
} = {}): Promise<ImportedSyncTree> {
  const compare = options.compare ?? compareCodePoints;
  input = input.filter(file => !file.path.startsWith('sing-sub/rulesets/'));
  const sidecar = input.find(file => file.path === SYNC_METADATA_PATH);
  const manifestFile = input.find(file => file.path === SYNC_MANIFEST_PATH);
  let manifestVersion: number | undefined;
  const manifestContent = options.manifestContent ?? manifestFile?.content;
  if (manifestContent !== undefined) {
    const manifest = parseJson({ path: SYNC_MANIFEST_PATH, content: manifestContent, contentHash: '' });
    const version = manifest && typeof manifest === 'object' ? (manifest as { schemaVersion?: unknown }).schemaVersion : undefined;
    if (version !== 2 && version !== 3 && version !== 4) {
      throw new SyncTreeValidationError('INVALID_SCHEMA', SYNC_MANIFEST_PATH, 'Unsupported sync manifest version');
    }
    manifestVersion = version;
  }
  const formatVersion = manifestVersion === 4 ? 4 : sidecar || manifestVersion === 3 || options.requireMetadata ? 3 : 2;
  if (formatVersion >= 3 && !sidecar) throw new SyncTreeValidationError('INVALID_SCHEMA', SYNC_METADATA_PATH, 'Restore required metadata.json before importing');
  let needsFormatUpgrade = manifestVersion === 2 || manifestVersion === 3;
  let portable: PortableMetadata | undefined;
  if (sidecar) {
    const parsed = portableMetadataSchema.safeParse(parseJson(sidecar));
    if (!parsed.success) throw new SyncTreeValidationError('INVALID_SCHEMA', sidecar.path, 'Invalid metadata document');
    portable = parsed.data;
    for (const path of Object.keys(portable.entities)) {
      if (!path.startsWith('sing-sub/rulesets/')) continue;
      if (formatVersion === 4) throw new SyncTreeValidationError('INVALID_SCHEMA', path, 'Retired rule set metadata is outside the current format');
      delete portable.entities[path];
      needsFormatUpgrade = true;
    }
  }
  const metadata: WorkspaceMetadata = { schemaVersion: 1, entities: {} };
  const warnings: string[] = [];
  const businessInput = input.filter(file => file.path !== SYNC_METADATA_PATH && file.path !== SYNC_MANIFEST_PATH);
  if (businessInput.length > MAX_SYNC_FILES) {
    throw new SyncTreeValidationError('TOO_MANY_FILES', '$', 'Sync file count exceeds the limit');
  }
  const profiles: Profile[] = [];
  const assets: WorkspaceSnapshot['assets'] = {
    nodes: {}, templates: {}, rulesets: {},
  };
  const paths = new Set<string>();
  const assetPaths = new Set<string>();
  const identities = new Set<string>();
  const documents = new Map<string, unknown>();
  let totalBytes = 0;

  const invalidFiles: SyncTreeValidationError[] = [];
  for (const file of input) {
    try {
      const control = file.path === SYNC_METADATA_PATH || file.path === SYNC_MANIFEST_PATH;
      const managed = parseSyncPath(file.path);
      if (!managed && !control) {
        throw new SyncTreeValidationError('UNSUPPORTED_PATH', file.path, 'Sync file path is not managed');
      }
      const pathKey = file.path.toLowerCase();
      const identityKey = managed ? `${managed.kind}:${managed.entityId.toLowerCase()}` : pathKey;
      if (paths.has(pathKey) || identities.has(identityKey)) {
        throw new SyncTreeValidationError('DUPLICATE_PATH', file.path, 'Sync tree contains a duplicate path');
      }
      paths.add(pathKey);
      identities.add(identityKey);
      const size = encoder.encode(file.content).byteLength;
      totalBytes += size;
      if (size > MAX_SYNC_FILE_BYTES || totalBytes > MAX_SYNC_TOTAL_BYTES) {
        throw new SyncTreeValidationError('SOURCE_TOO_LARGE', file.path, 'Sync source exceeds the size limit');
      }

      if (control) continue;
      if (!managed) throw new SyncTreeValidationError('UNSUPPORTED_PATH', file.path, 'Invalid path');
      const json = parseJson(file);
      documents.set(file.path, json);
      if (portable) {
        const entry = portable.entities[file.path];
        if (!entry) throw new SyncTreeValidationError('INVALID_SCHEMA', file.path, 'Metadata record is missing');
        metadata.entities[file.path] = structuredClone(entry);
      }
      if (managed.kind === 'configs') {
        const parsed = (formatVersion >= 3 ? profileDefinitionSchema : profileSchema).safeParse(json);
        if (!parsed.success) {
          throw new SyncTreeValidationError('INVALID_SCHEMA', file.path, 'Profile schema is invalid');
        }
        if (parsed.data.name !== managed.entityId) {
          throw new SyncTreeValidationError('NAME_MISMATCH', file.path, 'Profile name does not match its filename');
        }
        profiles.push(formatVersion >= 3 ? projectProfile(json as Profile, metadata.entities[file.path]) : json as Profile);
        continue;
      }

      if (!json || typeof json !== 'object' ||
          (managed.kind === 'templates' && Array.isArray(json))) {
        throw new SyncTreeValidationError('INVALID_SCHEMA', file.path, 'Asset JSON root is invalid');
      }
      const candidate = {
        path: file.path,
        note: noteFromJson(json),
        content: json,
      };
      const asset = jsonAssetSchema.safeParse(candidate);
      if (!asset.success) {
        throw new SyncTreeValidationError('INVALID_SCHEMA', file.path, 'Asset schema is invalid');
      }
      assetPaths.add(file.path);
      if (formatVersion >= 3) {
        try {
          const split = splitAsset(candidate as JsonAsset, metadata.entities[file.path]);
          if (JSON.stringify(split.asset.content) !== JSON.stringify(json)) throw new Error('Management fields must be in metadata.json');
          const entry = metadata.entities[file.path];
          for (const annotation of entry.editor?.annotations ?? []) {
            const root = json as Record<string, unknown>;
            const items = Array.isArray(json) && annotation.direction === 'outbound' ? json : root[`${annotation.direction}s`];
            if (!Array.isArray(items) || items.filter(item => item && typeof item === 'object' && item.tag === annotation.tag).length !== 1) {
              warnings.push(`${file.path}: annotation ${annotation.direction}/${annotation.tag} requires a unique current tag`);
            }
          }
          assets[managed.kind][managed.entityId] = { ...split.asset, ...(entry.note !== undefined ? { note: entry.note } : {}), ...(entry.updatedAt ? { updatedAt: entry.updatedAt } : {}) };
        } catch (error) { throw new SyncTreeValidationError('INVALID_SCHEMA', file.path, error instanceof Error ? error.message : 'Invalid asset'); }
      } else assets[managed.kind][managed.entityId] = candidate as JsonAsset;
    } catch (error) {
      if (!(error instanceof SyncTreeValidationError) || error.code === 'SOURCE_TOO_LARGE') throw error;
      invalidFiles.push(error);
    }
  }

  profiles.sort((left, right) => left.order - right.order || compare(left.name, right.name));
  for (const profile of profiles) {
    const references = [[profile.nodesPath, 'nodes'], [profile.templateUrl, 'templates']] as const;
    for (const [reference, kind] of references) {
      if (!reference) continue;
      if (parseSyncPath(reference)?.kind !== kind || !assetPaths.has(reference)) {
        invalidFiles.push(new SyncTreeValidationError(
          'MISSING_REFERENCE',
          `sing-sub/configs/${profile.name}.json`,
          `Profile references missing file ${reference}`,
        ));
      }
    }
  }
  if (invalidFiles.length) {
    const first = invalidFiles[0];
    const issues = new Map(invalidFiles.flatMap(error => error.issues).map(issue => [`${issue.path}:${issue.reason}`, issue]));
    throw new SyncTreeValidationError(first.code, first.path, first.message, [...issues.values()]);
  }

  if (portable) for (const path of Object.keys(portable.entities)) if (!paths.has(path.toLowerCase())) warnings.push(`${path}: orphan metadata ignored`);
  // Compare the actual remote tree. Metadata is independent of body changes.
  const rawFiles: SyncFile[] = [];
  const semanticFiles: SyncFile[] = [];
  for (const file of input.filter(file => file.path !== SYNC_MANIFEST_PATH)) {
    const value = file.path === SYNC_METADATA_PATH ? portable : documents.get(file.path);
    const content = file.path === SYNC_METADATA_PATH ? canonicalPrettyJson(value, compare) : orderedPrettyJson(value);
    rawFiles.push({ path: file.path, content, contentHash: await sha256Hex(content) });
    semanticFiles.push({ path: file.path, content: '', contentHash: await sha256Hex(canonicalPrettyJson(value, compare)) });
  }
  if (portable) {
    const semantic = structuredClone(portable);
    for (const file of semanticFiles) if (file.path !== SYNC_METADATA_PATH) {
      const entry = semantic.entities[file.path];
      if (entry) entry.contentHash = file.contentHash;
    }
    semanticFiles.find(file => file.path === SYNC_METADATA_PATH)!.contentHash = await sha256Hex(canonicalPrettyJson(semantic, compare));
  }
  rawFiles.sort((a, b) => compare(a.path, b.path));
  let projected = { profiles, assets, metadata };
  if (formatVersion === 2) {
    try {
      const converted = normalizeWorkspace({ schemaVersion: 3, workspaceId: 'import', revisionId: 'import', previousRevisionId: null,
        createdAt: '2000-01-01T00:00:00.000Z', settings: { userLogin: 'import', userAvatar: '', authVersion: 1, tokenVersion: 1 },
        profiles, assets, builds: {}, sync: { status: 'never' } });
      projected = { profiles: converted.profiles, assets: converted.assets, metadata: converted.metadata! };
    } catch (error) { throw new SyncTreeValidationError('INVALID_SCHEMA', '$', error instanceof Error ? error.message : 'Legacy metadata migration failed'); }
  }
  return { ...projected, formatVersion, needsFormatUpgrade, warnings, files: rawFiles,
    contentHash: await hashSyncFiles(semanticFiles, compare), serializedHash: await hashSyncFiles(rawFiles, compare) };
}
