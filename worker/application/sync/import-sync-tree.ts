import {
  jsonAssetSchema,
  profileDefinitionSchema, portableMetadataSchema,
  type WorkspaceMetadata,
  isPureAssetContent,
  type Profile,
  type WorkspaceSnapshot,
} from '../../../shared';
import { parseSyncPath, SYNC_METADATA_PATH, SYNC_MANIFEST_PATH, type SyncFile } from '../../domain/sync/sync-path';
import { projectProfile } from '../../lib/workspace-metadata';
import { parseStrictJson } from '../../lib/strict-json';
import { canonicalPrettyJson, compareCodePoints, orderedPrettyJson, sha256Hex } from '../../domain/revisions/canonical-json';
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
  formatVersion: 4;
  warnings: string[];
  assets: WorkspaceSnapshot['assets'];
  files: SyncFile[];
  contentHash: string;
  serializedHash: string;
}

function parseJson(file: SyncFile): unknown {
  try {
    return parseStrictJson(file.content);
  } catch {
    throw new SyncTreeValidationError('INVALID_JSON', file.path, 'Sync file is not valid JSON');
  }
}

export async function importSyncTree(input: SyncFile[], options: {
  manifestContent?: string;
  requireMetadata?: boolean;
} = {}): Promise<ImportedSyncTree> {
  const sidecar = input.find(file => file.path === SYNC_METADATA_PATH);
  const manifestFile = input.find(file => file.path === SYNC_MANIFEST_PATH);
  const manifestContent = options.manifestContent ?? manifestFile?.content;
  if (manifestContent !== undefined) {
    const manifest = parseJson({ path: SYNC_MANIFEST_PATH, content: manifestContent, contentHash: '' });
    const version = manifest && typeof manifest === 'object' ? (manifest as { schemaVersion?: unknown }).schemaVersion : undefined;
    if (version !== 4) {
      throw new SyncTreeValidationError('INVALID_SCHEMA', SYNC_MANIFEST_PATH, 'Unsupported sync manifest version');
    }
  }
  // An empty repository can receive its first push. A managed tree must have a sidecar.
  if (!sidecar && (options.requireMetadata || input.length || manifestContent !== undefined)) {
    throw new SyncTreeValidationError('INVALID_SCHEMA', SYNC_METADATA_PATH, 'Restore required metadata.json before importing');
  }
  const portable = sidecar ? portableMetadataSchema.safeParse(parseJson(sidecar)) : undefined;
  if (portable && !portable.success) throw new SyncTreeValidationError('INVALID_SCHEMA', SYNC_METADATA_PATH, 'Invalid metadata document');
  const document = portable?.data;
  const metadata: WorkspaceMetadata = { schemaVersion: 1, entities: {} };
  const warnings: string[] = [];
  const businessInput = input.filter(file => file.path !== SYNC_METADATA_PATH && file.path !== SYNC_MANIFEST_PATH);
  if (businessInput.length > MAX_SYNC_FILES) {
    throw new SyncTreeValidationError('TOO_MANY_FILES', '$', 'Sync file count exceeds the limit');
  }
  const profiles: Profile[] = [];
  const assets: WorkspaceSnapshot['assets'] = {
    nodes: {}, templates: {},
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
      const entry = document?.entities[file.path];
      if (!entry) throw new SyncTreeValidationError('INVALID_SCHEMA', file.path, 'Metadata record is missing');
      metadata.entities[file.path] = structuredClone(entry);
      if (managed.kind === 'configs') {
        const parsed = profileDefinitionSchema.safeParse(json);
        if (!parsed.success) {
          throw new SyncTreeValidationError('INVALID_SCHEMA', file.path, 'Profile schema is invalid');
        }
        if (parsed.data.name !== managed.entityId) {
          throw new SyncTreeValidationError('NAME_MISMATCH', file.path, 'Profile name does not match its filename');
        }
        profiles.push(projectProfile(json as Profile, metadata.entities[file.path]));
        continue;
      }

      if (!json || typeof json !== 'object' ||
          (managed.kind === 'templates' && Array.isArray(json))) {
        throw new SyncTreeValidationError('INVALID_SCHEMA', file.path, 'Asset JSON root is invalid');
      }
      const asset = jsonAssetSchema.safeParse({ path: file.path, content: json });
      if (!asset.success || !isPureAssetContent(asset.data.content)) {
        throw new SyncTreeValidationError('INVALID_SCHEMA', file.path, 'Asset schema is invalid');
      }
      assetPaths.add(file.path);
      for (const annotation of entry.editor?.annotations ?? []) {
        const root = json as Record<string, unknown>;
        const items = Array.isArray(json) && annotation.direction === 'outbound' ? json : root[`${annotation.direction}s`];
        if (!Array.isArray(items) || items.filter(item => item && typeof item === 'object' && item.tag === annotation.tag).length !== 1) {
          warnings.push(`${file.path}: annotation ${annotation.direction}/${annotation.tag} requires a unique current tag`);
        }
      }
      assets[managed.kind][managed.entityId] = {
        path: file.path, content: json as typeof asset.data.content,
        ...(entry.note !== undefined ? { note: entry.note } : {}),
        ...(entry.updatedAt ? { updatedAt: entry.updatedAt } : {}),
      };
    } catch (error) {
      if (!(error instanceof SyncTreeValidationError) || error.code === 'SOURCE_TOO_LARGE') throw error;
      invalidFiles.push(error);
    }
  }

  profiles.sort((left, right) => left.order - right.order || compareCodePoints(left.name, right.name));
  for (const profile of profiles) {
    const references = [...profile.nodesPaths.map(path => [path, 'nodes'] as const), [profile.templateUrl, 'templates']] as const;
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

  if (document) for (const path of Object.keys(document.entities)) if (!paths.has(path.toLowerCase())) warnings.push(`${path}: orphan metadata ignored`);
  // Compare the actual remote tree. Metadata is independent of body changes.
  const rawFiles: SyncFile[] = [];
  const semanticFiles: SyncFile[] = [];
  for (const file of input.filter(file => file.path !== SYNC_MANIFEST_PATH)) {
    const value = file.path === SYNC_METADATA_PATH ? document : documents.get(file.path);
    const content = file.path === SYNC_METADATA_PATH ? canonicalPrettyJson(value) : orderedPrettyJson(value);
    rawFiles.push({ path: file.path, content, contentHash: await sha256Hex(content) });
    semanticFiles.push({ path: file.path, content: '', contentHash: await sha256Hex(canonicalPrettyJson(value)) });
  }
  if (document) {
    const semantic = structuredClone(document);
    for (const file of semanticFiles) if (file.path !== SYNC_METADATA_PATH) {
      const entry = semantic.entities[file.path];
      if (entry) entry.contentHash = file.contentHash;
    }
    semanticFiles.find(file => file.path === SYNC_METADATA_PATH)!.contentHash = await sha256Hex(canonicalPrettyJson(semantic));
  }
  rawFiles.sort((a, b) => compareCodePoints(a.path, b.path));
  return { profiles, assets, metadata, formatVersion: 4, warnings, files: rawFiles,
    contentHash: await hashSyncFiles(semanticFiles), serializedHash: await hashSyncFiles(rawFiles) };
}
