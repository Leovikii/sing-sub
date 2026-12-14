import { REMOTE_ERRORS } from '../contracts/errors';
import { z } from 'zod';

export const entityPathSchema = z.string().regex(/^sing-sub\/(configs|nodes|templates)\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}\.json$/);
export const MAX_AUTO_SUBSCRIPTIONS = 10;
const counter = z.number().int().nonnegative().optional();
export const remoteSubscriptionSchema = z.strictObject({
  bindingId: z.uuid(),
  enabled: z.boolean(),
  intervalHours: z.literal([0, 24, 72, 168]),
  host: z.string().max(260).regex(/^[a-zA-Z0-9.:[\]-]+$/),
  tagPrefix: z.string().max(128).optional(),
  lastUpdatedAt: z.iso.datetime().optional(),
  lastStatus: z.enum(['ok', 'error']).optional(),
  lastErrorCode: z.enum(REMOTE_ERRORS).optional(),
  nodeCount: counter,
  skippedCount: counter,
  subscriptionInfo: z.strictObject({ upload: counter, download: counter, total: counter, expire: counter }).optional(),
});
export type RemoteSubscription = z.infer<typeof remoteSubscriptionSchema> & { lastCheckedAt?: string };
export const entityMetadataSchema = z.object({
  // Preserve the repository's existing sync binding; body edits do not rewrite metadata.
  contentHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  note: z.string().optional(),
  order: z.number().int().nonnegative().optional(),
  createdAt: z.iso.datetime().optional(),
  updatedAt: z.iso.datetime().optional(),
  display: z.object({ outboundOrder: z.array(z.string().min(1)).refine(tags => new Set(tags).size === tags.length) }).strict().optional(),
  editor: z.object({
    remoteSubscription: remoteSubscriptionSchema.optional(),
    annotations: z.array(z.object({
      direction: z.enum(['inbound', 'outbound']), tag: z.string().min(1), note: z.string(),
    }).strict()).refine(items => new Set(items.map(item => `${item.direction}:${item.tag}`)).size === items.length).optional(),
  }).strict().optional(),
}).strict();
export type EntityMetadata = z.infer<typeof entityMetadataSchema>;

function validateKinds(document: { entities: Record<string, EntityMetadata> }, context: z.RefinementCtx) {
  const paths = new Set<string>();
  let automatic = 0;
  for (const [path, metadata] of Object.entries(document.entities)) {
    const subscription = metadata.editor?.remoteSubscription;
    if (subscription?.enabled && subscription.intervalHours && ++automatic > MAX_AUTO_SUBSCRIPTIONS) {
      context.addIssue({ code: 'custom', path: ['entities', path], message: 'REMOTE_LIMIT' });
    }
    const kind = path.split('/')[1];
    if (paths.has(path.toLowerCase()) || (metadata.display && kind !== 'templates') ||
        (metadata.editor?.remoteSubscription && kind !== 'nodes') ||
        (metadata.editor?.annotations && !['nodes', 'templates'].includes(kind)) ||
        (metadata.createdAt && kind !== 'configs')) {
      context.addIssue({ code: 'custom', path: ['entities', path], message: 'Invalid metadata kind or duplicate identity' });
    }
    paths.add(path.toLowerCase());
  }
}
export const workspaceMetadataSchema = z.object({
  schemaVersion: z.literal(1), entities: z.record(entityPathSchema, entityMetadataSchema),
}).strict().superRefine(validateKinds);
export const portableMetadataSchema = z.object({
  schemaVersion: z.literal(1),
  entities: z.record(entityPathSchema, entityMetadataSchema.extend({ contentHash: z.string().regex(/^[a-f0-9]{64}$/) })),
}).strict().superRefine(validateKinds);
export type WorkspaceMetadata = z.infer<typeof workspaceMetadataSchema>;
export type PortableMetadata = z.infer<typeof portableMetadataSchema>;

export const metadataCommandSchema = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('order'), kind: z.enum(['configs', 'nodes', 'templates']), paths: z.array(entityPathSchema), expectedRevision: z.string().min(1) }).strict(),
  z.object({ operation: z.literal('display'), path: entityPathSchema.refine(path => path.startsWith('sing-sub/templates/')),
    outboundOrder: z.array(z.string().min(1)), expectedRevision: z.string().min(1) }).strict(),
]).superRefine((command, context) => {
  const values = command.operation === 'order' ? command.paths : command.outboundOrder;
  if (new Set(values).size !== values.length) context.addIssue({ code: 'custom', message: 'Order contains duplicates' });
  if (command.operation === 'order' && command.paths.some(path => !path.startsWith(`sing-sub/${command.kind}/`))) {
    context.addIssue({ code: 'custom', path: ['paths'], message: 'Order contains an entity of a different kind' });
  }
});
export type MetadataCommand = z.infer<typeof metadataCommandSchema>;
export const entityEditMetadataSchema = entityMetadataSchema.pick({ note: true, editor: true });
export type EntityEditMetadata = z.infer<typeof entityEditMetadataSchema>;
