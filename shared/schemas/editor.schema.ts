import { z } from 'zod/mini';

export const SAFE_ENTITY_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

export const filterActionSchema = z.strictObject({
  action: z.enum(['include', 'exclude']),
  keyword: z.string(),
});

export const outboundRuleSchema = z.strictObject({
  group: z.string(),
  filters: z.array(filterActionSchema),
});

export const inboundRuleSchema = z.strictObject({
  tag: z.string(),
  filters: z.array(filterActionSchema),
});

export const profileFields = z.strictObject({
  name: z.string().check(z.maxLength(128), z.regex(SAFE_ENTITY_NAME)),
  note: z.optional(z.string()),
  templateUrl: z.string().check(z.refine(value => !/^https?:\/\//i.test(value), {
    message: 'External templates are not supported',
  })),
  nodesPaths: z.pipe(z.array(z.string().check(z.minLength(1))), z.transform(paths => [...new Set(paths)])),
  rules: z.array(outboundRuleSchema),
  inboundRules: z.array(inboundRuleSchema),
  created_at: z.optional(z.number()),
  updated_at: z.optional(z.number()),
  order: z.int().check(z.nonnegative()),
});

const requiredText = z.string().check(z.refine(value => value.trim().length > 0));
const nodes = z.array(z.looseObject({ type: requiredText, tag: requiredText })
  .check(z.refine(node => !('note' in node || '_sing_sub' in node))))
  .check(z.refine(items => new Set(items.map(item => item.tag)).size === items.length, 'duplicateTag'));

export const nodeSetSchema = z.looseObject({
  inbounds: z.optional(nodes),
  outbounds: z.optional(nodes),
}).check(z.refine(root => !('note' in root || '_sing_sub' in root || 'type' in root || 'tag' in root)));
