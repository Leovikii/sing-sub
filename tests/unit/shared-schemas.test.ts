import { describe, expect, it } from 'vitest';
import {
  profileSchema, nodeSetSchema, readFilterNodes,
  putStateRequestSchema,
  stateDataSchema,
} from '../../shared';

const validProfile = {
  name: 'default',
  templateUrl: 'sing-sub/templates/default.json',
  nodesPaths: ['sing-sub/nodes/default.json'],
  rules: [{ group: 'proxy', filters: [{ action: 'include' as const, keyword: 'HK' }] }],
  inboundRules: [{ tag: 'tun', filters: [{ action: 'exclude' as const, keyword: 'LAN' }] }],
  order: 0,
};

describe('shared request schemas', () => {
  it('parses a complete nested profile', () => {
    expect(profileSchema.parse(validProfile)).toEqual(validProfile);
    expect(profileSchema.safeParse({ ...validProfile, nodesPath: '' }).success).toBe(false);
    expect(profileSchema.parse({ ...validProfile, nodesPaths: ['b', 'a', 'b'] }).nodesPaths).toEqual(['b', 'a']);
  });

  it('ignores non-collection roots on reads and validates new writes', () => {
    const node = { type: 'http', tag: 'x' };
    for (const legacy of [node, [node]]) {
      expect(readFilterNodes(legacy, 'inbounds')).toEqual([]);
      expect(readFilterNodes(legacy, 'outbounds')).toEqual([]);
      expect(nodeSetSchema.safeParse(legacy).success).toBe(false);
    }
    expect(nodeSetSchema.safeParse({ inbounds: [node], outbounds: [node] }).success).toBe(true);
    for (const invalid of [{ note: '' }, { inbounds: {} }, { outbounds: [node, node] },
      { inbounds: [{ ...node, type: ' ' }] }, { outbounds: [{ ...node, _sing_sub: {} }] }]) {
      expect(nodeSetSchema.safeParse(invalid).success).toBe(false);
    }
  });

  it('rejects invalid nested filter actions', () => {
    const profile = structuredClone(validProfile) as Record<string, any>;
    profile.rules[0].filters[0].action = 'allow';
    expect(profileSchema.safeParse(profile).success).toBe(false);
  });

  it('rejects external profile templates', () => {
    const profile = { ...validProfile, templateUrl: 'https://example.com/template.json' };
    expect(profileSchema.safeParse(profile).success).toBe(false);
  });

  it('rejects removed adapter references instead of silently accepting them', () => {
    expect(profileSchema.safeParse({ ...validProfile, adapterUrl: 'sing-sub/adapters/momo.json' }).success).toBe(false);
    expect(profileSchema.safeParse({ ...validProfile, adapterUrl: '' }).success).toBe(false);
  });

  it('rejects duplicate profile names', () => {
    expect(stateDataSchema.safeParse({ profiles: [validProfile, validProfile] }).success).toBe(false);
  });

  it('rejects unknown request fields', () => {
    expect(putStateRequestSchema.safeParse({
      state: { profiles: [validProfile] },
      expectedRevision: 'revision-1',
      force: true,
    }).success).toBe(false);
  });

});
