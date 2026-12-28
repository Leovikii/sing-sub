import { describe, expect, it } from 'vitest';
import { buildProfile } from '../../worker/lib/builder';
import type { Profile } from '../../shared';

const profile: Profile = {
  name: 'default',
  templateUrl: 'sing-sub/templates/default.json',
  nodesPaths: ['sing-sub/nodes/default.json'],
  rules: [{ group: 'proxy', filters: [{ action: 'include', keyword: 'HK' }] }],
  inboundRules: [{ tag: 'tun', filters: [{ action: 'exclude', keyword: 'blocked' }] }],
  order: 0,
};

describe('profile builder', () => {
  it('checks only selected DNS references and requires a resolver for multi-DNS hostnames', async () => {
    const build = (server: string, resolver?: unknown, fallback?: unknown, tags = ['a', 'b']) => buildProfile(profile, {
      loadTemplate: async () => ({ dns: { servers: tags.map(tag => ({ type: 'local', tag })) },
        route: { default_domain_resolver: fallback }, outbounds: [{ tag: 'proxy', outbounds: [] }] }),
      loadRepoJson: async () => ({ outbounds: [
        { tag: 'HK', server, domain_resolver: resolver }, { tag: 'US', server, domain_resolver: 'absent' },
      ] }),
    });
    await expect(build('a.example')).rejects.toThrow('Multiple DNS');
    await expect(build('a.example', 'local', 'a')).rejects.toThrow('Unknown DNS');
    await expect(build('a.example', undefined, { server: 'local' })).rejects.toThrow('Unknown DNS');
    await expect(build('a.example', { server: 'b' })).resolves.toContain('HK');
    await expect(build('a.example', undefined, undefined, ['a'])).resolves.toContain('HK');
    for (const ip of ['192.0.2.1', '2001:db8::1']) await expect(build(ip)).resolves.toContain('HK');
  });
  it('merges in path order and keeps directions separate', async () => {
    const result = JSON.parse(await buildProfile({ ...profile, nodesPaths: ['b', 'a'] }, {
      loadTemplate: async () => ({ inbounds: [], outbounds: [{ tag: 'proxy', outbounds: [] }] }),
      loadRepoJson: async path => path === 'b' ? { outbounds: [{ tag: 'HK', server: 'first' }] } :
        { outbounds: [{ tag: 'HK', server: 'second' }, { tag: 'HK2' }] },
    }));
    expect(result.inbounds).toEqual([]);
    expect(result.outbounds).toEqual([{ tag: 'proxy', outbounds: ['HK', 'HK2'] },
      { tag: 'HK', server: 'first' }, { tag: 'HK2' }]);
  });

  it('keeps anchors and insertion cursors ordered and drops invalid node entries', async () => {
    const config = JSON.parse(await buildProfile({
      ...profile,
      rules: [{ group: 'proxy', filters: [] }],
      inboundRules: [
        { tag: 'later', filters: [{ action: 'include', keyword: 'first-later' }] },
        { tag: 'earlier', filters: [{ action: 'include', keyword: 'insert-before' }] },
        { tag: 'later', filters: [{ action: 'include', keyword: 'second-later' }] },
      ],
    }, {
      loadTemplate: async () => ({
        inbounds: [null, { tag: 'earlier' }, { tag: 'later' }, 7],
        outbounds: [false, { tag: 'proxy', outbounds: [] }],
      }),
      loadRepoJson: async () => ({
        inbounds: [null, { tag: 'first-later' }, { tag: 'insert-before' }, { tag: 'second-later' }],
        outbounds: [null, {}, { tag: '' }, { tag: 'valid' }],
      }),
    }));
    expect(config.inbounds.map((entry: { tag: string }) => entry.tag)).toEqual([
      'earlier', 'insert-before', 'later', 'first-later', 'second-later',
    ]);
    expect(config.outbounds).toEqual([{ tag: 'proxy', outbounds: ['valid'] }, { tag: 'valid' }]);
  });

  it('rejects missing templates', async () => {
    await expect(buildProfile(profile, { loadTemplate: async () => null, loadRepoJson: async () => null }))
      .rejects.toThrow('Template not found');
  });

  it('preserves template key order and selected node source order', async () => {
    const orderedProfile: Profile = {
      ...profile,
      rules: [{ group: 'proxy', filters: [{ action: 'include', keyword: 'node' }] }],
      inboundRules: [
        { tag: 'tun', filters: [{ action: 'include', keyword: 'inbound-a' }] },
        { tag: 'tun', filters: [{ action: 'include', keyword: 'inbound-b' }] },
      ],
    };
    const template = {
      experimental: { cache_file: 'cache.db' },
      log: { level: 'info' },
      inbounds: [{ type: 'tun', tag: 'tun' }],
      outbounds: [{ type: 'selector', tag: 'proxy', outbounds: ['direct'] }],
      route: { final: 'proxy' },
    };
    const nodes = {
      inbounds: [
        { type: 'mixed', tag: 'inbound-a' },
        { type: 'mixed', tag: 'inbound-b' },
      ],
      outbounds: [
        { type: 'vmess', tag: 'node-z' },
        { type: 'vmess', tag: 'node-a' },
      ],
    };

    const result = await buildProfile(orderedProfile, {
      loadTemplate: async () => template,
      loadRepoJson: async () => nodes,
    });

    expect(Object.keys(JSON.parse(result))).toEqual([
      'experimental', 'log', 'inbounds', 'outbounds', 'route',
    ]);
    const parsed = JSON.parse(result);
    expect(parsed.outbounds.map((item: { tag: string }) => item.tag)).toEqual([
      'proxy', 'node-z', 'node-a',
    ]);
    expect(parsed.inbounds.map((item: { tag: string }) => item.tag)).toEqual([
      'tun', 'inbound-a', 'inbound-b',
    ]);
  });

  it('inserts included outbounds and excludes matching inbounds without changing template rules', async () => {
    const template = {
      log: { level: 'info' },
      inbounds: [{ type: 'tun', tag: 'tun' }],
      outbounds: [{ type: 'selector', tag: 'proxy', outbounds: ['direct'] }],
      route: { rules: [{ action: 'sniff' }, { action: 'hijack-dns', protocol: 'dns' }] },
    };
    const nodes = {
      inbounds: [
        { type: 'mixed', tag: 'lan' },
        { type: 'mixed', tag: 'blocked-lan' },
      ],
      outbounds: [
        { type: 'vmess', tag: 'HK-1' },
        { type: 'vmess', tag: 'US-1' },
      ],
    };
    const resources = {
      loadTemplate: async () => template,
      loadRepoJson: async () => nodes,
    };

    const result = JSON.parse(await buildProfile(profile, resources));

    expect(result.log.level).toBe('info');
    expect(result.route.rules).toEqual([
      { action: 'sniff' },
      { action: 'hijack-dns', protocol: 'dns' },
    ]);
    expect(result.inbounds.map((item: { tag: string }) => item.tag)).toEqual(['tun', 'lan']);
    expect(result.outbounds[0].outbounds).toEqual(['direct', 'HK-1']);
    expect(result.outbounds.map((item: { tag: string }) => item.tag)).toEqual(['proxy', 'HK-1']);
    expect(template.log.level).toBe('info');
    expect(nodes.outbounds).toHaveLength(2);
  });


});


describe('runtime configuration metadata boundary', () => {
  it('removes editor metadata at config/node boundaries without mutating sources or arbitrary maps', async () => {
    const template = {
      note: 'Windows GUI', _sing_sub: { note: 'editor' },
      log: { level: 'info' },
      inbounds: [{ type: 'mixed', tag: 'tun', note: 'anchor', _sing_sub: {} }],
      outbounds: [{ type: 'selector', tag: 'proxy', outbounds: [], note: 'selector' }],
    };
    const node = { type: 'vmess', tag: 'HK-1', note: 'node', _sing_sub: {}, transport: { type: 'http', headers: { note: 'business-value', _sing_sub: 'also-business' } } };
    const nodes = { note: 'collection', inbounds: [{ type: 'mixed', tag: 'LAN', note: 'inbound' }], outbounds: [node] };
    const before = structuredClone({ template, nodes });
    const result = JSON.parse(await buildProfile({ ...profile, note: 'profile', inboundRules: [{ tag: 'tun', filters: [{ action: 'include', keyword: 'LAN' }] }] }, {
      loadTemplate: async () => template, loadRepoJson: async () => nodes,
    }));
    expect(result).not.toHaveProperty('note');
    expect(result).not.toHaveProperty('_sing_sub');
    for (const item of [...result.inbounds, ...result.outbounds]) {
      expect(item).not.toHaveProperty('note');
      expect(item).not.toHaveProperty('_sing_sub');
    }
    expect(result.outbounds[1].transport.headers).toEqual(node.transport.headers);
    expect(Object.keys(result)).toEqual(['log', 'inbounds', 'outbounds']);
    expect({ template, nodes }).toEqual(before);
  });

  it('deduplicates merged tags against template tags and applies all outbound rules per group', async () => {
    const result = JSON.parse(await buildProfile({
      ...profile,
      rules: [
        { group: 'proxy', filters: [{ action: 'include', keyword: 'HK' }] },
        { group: 'proxy', filters: [{ action: 'include', keyword: 'JP' }] },
      ],
      inboundRules: [{ tag: 'tun', filters: [{ action: 'include', keyword: 'in' }] }],
    }, {
      loadTemplate: async () => ({
        inbounds: [{ type: 'tun', tag: 'tun-in' }],
        outbounds: [
          { type: 'direct', tag: 'DR' },
          { type: 'selector', tag: 'proxy', outbounds: ['DR', 'HK-1'] },
        ],
      }),
      loadRepoJson: async () => ({
        inbounds: [
          { type: 'mixed', tag: 'tun-in' },
          { type: 'mixed', tag: 'extra-in' },
        ],
        outbounds: [
          { type: 'direct', tag: 'DR' },
          { type: 'vless', tag: 'HK-1' },
          { type: 'vless', tag: 'JP-1' },
        ],
      }),
    }));
    expect(result.inbounds.map((item: { tag: string }) => item.tag)).toEqual(['tun-in', 'extra-in']);
    expect(result.outbounds[1].outbounds).toEqual(['DR', 'HK-1', 'JP-1']);
    expect(result.outbounds.map((item: { tag: string }) => item.tag)).toEqual(['DR', 'proxy', 'HK-1', 'JP-1']);
  });
});
