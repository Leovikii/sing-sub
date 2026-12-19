// TEMP-COMPAT[B3-15][remove-before=3.2.0] Beta migration only. Remove after verified v6 cutover.
import { z } from 'zod';
import { workspaceSnapshotSchema, remoteSubscriptionSchema, entityMetadataSchema, entityPathSchema } from '../../../shared';
import { stripRetiredMetadata } from '../../lib/workspace-metadata';

const opaqueIdSchema = workspaceSnapshotSchema.shape.workspaceId;
const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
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
  userLogin: z.string().min(1).optional(),
  userAvatar: z.string().optional(),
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

const oldSubscription = remoteSubscriptionSchema.extend({ enabled: z.boolean() });
const legacy = z.strictObject({
  ...workspaceSnapshotSchema.shape, schemaVersion: z.literal(5),
  sync: syncMetadataSchema, settings: workspaceSettingsSchema,
  metadata: z.strictObject({
    schemaVersion: z.literal(1),
    entities: z.record(entityPathSchema, entityMetadataSchema.extend({
      contentHash: sha256Schema.optional(),
      editor: z.strictObject({ remoteSubscription: oldSubscription.optional() }).optional(),
    })),
  }),
});

export function upgradeV5(raw: unknown) {
  if (!raw || typeof raw !== 'object' || !('metadata' in raw)) throw new Error('Invalid legacy workspace');
  if ('migration' in raw) delete raw.migration;
  stripRetiredMetadata(raw.metadata);
  const { sync, settings, ...snapshot } = legacy.parse(raw);
  void sync;
  for (const entry of Object.values(snapshot.metadata.entities)) {
    delete entry.contentHash;
    const remote = entry.editor?.remoteSubscription;
    if (remote) {
      if (!remote.enabled) remote.intervalHours = 0;
      Reflect.deleteProperty(remote, 'enabled');
    }
  }
  return workspaceSnapshotSchema.parse({ ...snapshot, schemaVersion: 6, settings: { tokenVersion: settings.tokenVersion } });
}
