import { z } from 'zod';
import { omit } from 'zod/mini';
import { profileFields, SAFE_ENTITY_NAME } from './editor.schema';
export { SAFE_ENTITY_NAME, filterActionSchema, outboundRuleSchema, inboundRuleSchema } from './editor.schema';

export const profileSchema = profileFields;

// Persisted definition. Profile remains the form/API projection only.
export const profileDefinitionSchema = omit(profileFields, {
  note: true, order: true, created_at: true, updated_at: true,
});
export type ProfileDefinition = z.infer<typeof profileDefinitionSchema>;

export const stateDataSchema = z.object({
  profiles: z.array(profileSchema),
}).strict().superRefine(({ profiles }, context) => {
  const names = new Set<string>();
  for (const [index, profile] of profiles.entries()) {
    const key = profile.name.toLowerCase();
    if (names.has(key)) {
      context.addIssue({
        code: 'custom',
        path: ['profiles', index, 'name'],
        message: `Duplicate profile name: ${profile.name}`,
      });
    }
    names.add(key);
  }
});

export const putStateRequestSchema = z.object({
  state: stateDataSchema,
  expectedRevision: z.string().min(1),
  profileName: z.string().regex(SAFE_ENTITY_NAME).optional(),
  oldProfileName: z.string().regex(SAFE_ENTITY_NAME).optional(),
}).strict();

export type FilterAction = OutboundRule['filters'][number];
export type OutboundRule = Profile['rules'][number];
export type InboundRule = Profile['inboundRules'][number];
export type Profile = z.infer<typeof profileSchema>;
export type StateData = z.infer<typeof stateDataSchema>;
export type PutStateRequest = z.infer<typeof putStateRequestSchema>;
