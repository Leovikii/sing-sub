import { z } from 'zod';
import { profileDefinitionSchema, type Profile } from './profile.schema';

import { workspaceMetadataSchema } from './metadata.schema';

const opaqueIdSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/);
const entityIdSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/);
const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

export const jsonAssetSchema = z.object({
  path: z.string().min(1),
  note: z.string().optional(),
  content: z.json(),
  updatedAt: z.iso.datetime().optional(),
}).strict();

export const syncMetadataSchema = z.object({
  status: z.enum(['never', 'synced', 'local-ahead', 'remote-ahead', 'conflict', 'running', 'failed']),
  baseWorkspaceRevision: opaqueIdSchema.optional(),
  baseRemoteRevision: z.string().optional(),
  baseContentHash: sha256Schema.optional(),
  baseWorkspaceContentHash: sha256Schema.optional(),
  baseHashVersion: z.literal(2).optional(),
  baseFormatVersion: z.literal(4).optional(),
  baseRepository: z.string().regex(/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/).optional(),
  updatedAt: z.iso.datetime().optional(),
}).strict().superRefine((sync, context) => {
  const base = [
    sync.baseWorkspaceRevision,
    sync.baseRemoteRevision,
    sync.baseContentHash,
    sync.baseRepository,
  ];
  if (base.some(Boolean) && !base.every(Boolean)) {
    context.addIssue({ code: 'custom', path: ['baseContentHash'], message: 'Sync base fields must be complete' });
  }
});

const workspaceSettings = z.object({
  owner: z.string().min(1).optional(),
  repo: z.string().min(1).optional(),
  userLogin: z.string().min(1),
  userAvatar: z.string(),
  defaultBranch: z.string().min(1).optional(),
  tokenVersion: z.number().int().nonnegative(),
}).strict();

function validateCoordinates(settings: z.infer<typeof workspaceSettings>, context: z.RefinementCtx) {
  if (Boolean(settings.owner) !== Boolean(settings.repo)) {
    context.addIssue({
      code: 'custom',
      path: ['owner'],
      message: 'GitHub owner and repository must be configured together',
    });
  }
}
export const workspaceSettingsSchema = workspaceSettings.superRefine(validateCoordinates);

export const migrationMetadataSchema = z.object({
  source: z.enum(['github-kv-legacy', 'github-import']),
  owner: z.string().min(1),
  repo: z.string().min(1),
  branch: z.string().min(1),
  commitSha: z.string().min(1),
  migratedAt: z.iso.datetime(),
}).strict();

const pureAsset = jsonAssetSchema.omit({ note: true, updatedAt: true });
const persistedWorkspaceV5 = z.strictObject({
  schemaVersion: z.literal(5),
  workspaceId: opaqueIdSchema,
  revisionId: opaqueIdSchema,
  previousRevisionId: opaqueIdSchema.nullable(),
  createdAt: z.iso.datetime(),
  settings: workspaceSettingsSchema,
  profiles: z.array(profileDefinitionSchema),
  assets: z.strictObject({
    nodes: z.record(entityIdSchema, pureAsset),
    templates: z.record(entityIdSchema, pureAsset),
  }),
  metadata: workspaceMetadataSchema,
  sync: syncMetadataSchema,
  migration: migrationMetadataSchema.optional(),
});

export function isPureAssetContent(root: JsonAsset['content']) {
  const managed = (value: unknown) => value !== null && typeof value === 'object' &&
    !Array.isArray(value) && ('note' in value || '_sing_sub' in value);
  if (managed(root)) return false;
  if (Array.isArray(root)) return !root.some(managed);
  if (!root || typeof root !== 'object') return true;
  return [root.inbounds, root.outbounds].every(items => !Array.isArray(items) || !items.some(managed));
}

function validatePersistedWorkspace(snapshot: z.infer<typeof persistedWorkspaceV5>, context: z.RefinementCtx) {
  const paths = new Set<string>();
  const add = (path: string) => {
    if (paths.has(path.toLowerCase()) || !Object.hasOwn(snapshot.metadata.entities, path)) {
      context.addIssue({ code: 'custom', path: ['metadata', 'entities', path], message: 'Duplicate entity or missing metadata record' });
    }
    paths.add(path.toLowerCase());
  };
  for (const profile of snapshot.profiles) add(`sing-sub/configs/${profile.name}.json`);
  for (const kind of ['nodes', 'templates'] as const) {
    for (const [id, asset] of Object.entries(snapshot.assets[kind])) {
      const expected = `sing-sub/${kind}/${id}.json`;
      add(expected);
      if (asset.path !== expected || !isPureAssetContent(asset.content)) {
        context.addIssue({ code: 'custom', path: ['assets', kind, id], message: 'Invalid pure asset or path identity' });
      }
    }
  }
  for (const path of Object.keys(snapshot.metadata.entities)) if (!paths.has(path.toLowerCase())) {
    context.addIssue({ code: 'custom', path: ['metadata', 'entities', path], message: 'Orphan snapshot metadata' });
  }
}

export const workspaceSnapshotSchema = persistedWorkspaceV5.superRefine(validatePersistedWorkspace);
export type CurrentWorkspaceSnapshot = z.infer<typeof workspaceSnapshotSchema>;
// Management fields are projected for editing only.
export type WorkspaceSnapshot = Omit<CurrentWorkspaceSnapshot, 'profiles' | 'assets'> & {
  profiles: Profile[];
  assets: Record<'nodes' | 'templates', Record<string, JsonAsset>>;
};

export const workspaceHeadSchema = z.object({
  schemaVersion: z.literal(1),
  workspaceId: opaqueIdSchema,
  currentRevision: opaqueIdSchema,
  previousRevision: opaqueIdSchema.nullable(),
  updatedAt: z.iso.datetime(),
  contentHash: sha256Schema,
}).strict();

export const privateCredentialsSchema = z.object({
  schemaVersion: z.literal(1),
  workspaceId: opaqueIdSchema,
  remoteSubscriptions: z.record(z.string(), z.record(z.uuid(), z.strictObject({
    version: z.literal(1), iv: z.base64(), ciphertext: z.base64(),
  }))).optional(),
  github: z.object({
    pat: z.string().min(1),
    owner: z.string().min(1),
    repo: z.string().min(1),
    defaultBranch: z.string().min(1),
  }).strict().optional(),
  updatedAt: z.iso.datetime(),
}).strict();

export type JsonAsset = z.infer<typeof jsonAssetSchema>;
export type SyncMetadata = z.infer<typeof syncMetadataSchema>;
export type WorkspaceSettings = z.infer<typeof workspaceSettingsSchema>;

export type WorkspaceHeadDocument = z.infer<typeof workspaceHeadSchema>;
export type PrivateCredentials = z.infer<typeof privateCredentialsSchema>;
