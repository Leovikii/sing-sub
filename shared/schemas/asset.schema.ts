import { entityEditMetadataSchema } from './metadata.schema';
import { z } from 'zod';

export { nodeSetSchema } from './editor.schema';

export const putFileRequestSchema = z.object({
  path: z.string().min(1),
  content: z.string(),
  metadata: entityEditMetadataSchema.optional(),
  expectedRevision: z.string().min(1),
  sha: z.string().nullable().optional(),
  oldPath: z.string().optional(),
}).strict();

export const editorSelectionSchema = z.strictObject({
  template: z.string().max(160),
  nodes: z.array(z.string().max(160)).max(1024),
});
export type EditorSelection = z.infer<typeof editorSelectionSchema>;
export type EditorResources = { revision: string; template: Record<string, unknown> | null; nodes: unknown[] };

export type PutFileRequest = z.infer<typeof putFileRequestSchema>;
