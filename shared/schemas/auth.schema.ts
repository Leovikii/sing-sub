import { z } from 'zod';

export const resetSubscriptionTokenRequestSchema = z.object({
  expectedRevision: z.string().min(1),
  confirm: z.literal(true),
}).strict();

export type ResetSubscriptionTokenRequest = z.infer<typeof resetSubscriptionTokenRequestSchema>;
