import { describe, expect, it } from 'vitest';
import { convertSubscription, parseUserInfo } from '../../worker/domain/subscription/converter';
import { buildProfile } from '../../worker/lib/builder';

const uuid = '58300eee-2972-4a79-8c1b-1785561e22ea';
const vmess = btoa(JSON.stringify({ ps: 'vm', add: 'vm.example', port: '443', id: uuid, net: 'ws', path: '/socket', host: 'ws.example', tls: 'tls' }));
const cases = [
  ['vless://' + uuid + '@a.example:443?security=reality&pbk=CAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAg&sid=12&fp=chrome&type=grpc&serviceName=foo#HK', { type: 'vless', uuid, tls: { reality: { public_key: 'CAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAg' }, utls: { fingerprint: 'chrome' } }, transport: { type: 'grpc', service_name: 'foo' } }],
  ['vmess://' + vmess, { type: 'vmess', uuid, transport: { type: 'ws', path: '/socket', headers: { Host: 'ws.example' } } }],
  ['vmess://' + uuid + '@a.example:123?type=httpupgrade', { type: 'vmess', transport: { type: 'httpupgrade' } }],
  ['trojan://p%40ss@host.example:443?type=http&host=foo', { type: 'trojan', password: 'p@ss', tls: { enabled: true }, transport: { type: 'http', host: ['foo'] } }],
  ['ss://' + btoa('aes-128-gcm:p:q') + '@a.example:333/?plugin=v2ray-plugin%3Btls', { type: 'shadowsocks', password: 'p:q', plugin: 'v2ray-plugin', plugin_opts: 'tls' }],
  ['ss://' + btoa('aes-256-gcm:pass@a.example:443'), { type: 'shadowsocks', method: 'aes-256-gcm' }],
  ['hy2://p@a.example:443?obfs=salamander&obfs-password=ob&upmbps=10&downmbps=15', { type: 'hysteria2', up_mbps: 10, down_mbps: 15, obfs: { type: 'salamander', password: 'ob' } }],
  ['tuic://' + uuid + ':pass@a.example:443', { type: 'tuic', uuid, password: 'pass' }],
  ['anytls://p@a.example:443?sni=test.example', { type: 'anytls', tls: { server_name: 'test.example' } }],
  ['socks://u:p@[2001:db8::1]:1080', { type: 'socks', username: 'u', server: '2001:db8::1' }],
  ['http://u:p@a.example:80', { type: 'http', server_port: 80, password: 'p' }],
] as const;

describe('subscription conversion', () => {
  it('requires direct TLS for Vision and preserves certificate pins', () => {
    const tls = { enabled: true, certificate_public_key_sha256: [btoa('x'.repeat(32))] };
    const node = { type: 'vless', tag: 'v', server: 'a.example', server_port: 443, uuid, flow: 'xtls-rprx-vision', tls };
    const result = convertSubscription(JSON.stringify([node, { ...node, tls: undefined },
      { ...node, transport: { type: 'grpc' } }, { ...node, multiplex: { enabled: true } }]));
    expect(result.outbounds).toEqual([node]);
  });

  it('supports Hysteria2 port hopping without a fixed port', () => {
    const node = { type: 'hysteria2', tag: 'hy', server: 'a.example', server_ports: ['443:450'],
      password: 'p', tls: { enabled: true } };
    expect(convertSubscription(JSON.stringify([node, { ...node, server_ports: [] },
      { ...node, server_ports: ['443:99999'] }])).outbounds).toEqual([node]);
  });
  for (const [uri, expected] of cases) it('converts ' + expected.type, () => {
    expect(convertSubscription(uri).outbounds[0]).toMatchObject(expected);
  });
  it('decodes wrapped lists, filters invalid lines and disambiguates names', () => {
    const { outbounds, stats } = convertSubscription(btoa('http://x.example:8080#HK\ninvalid\nsocks://x.example:8080#HK'), 'A ');
    expect(outbounds.map(node => node.tag)).toEqual(['A HK', 'A HK (2)']);
    expect(stats).toEqual({ nodeCount: 2, skippedCount: 1 });
  });
  it('converts Clash proxies without importing unrelated keys', () => {
    const result = convertSubscription('proxies:\n  - {name: US, type: ss, server: a.test, port: 443, cipher: aes-128-gcm, password: abc}\n  - {type: unknown}');
    expect(result.outbounds).toEqual([{ tag: 'US', type: 'shadowsocks', server: 'a.test', server_port: 443, method: 'aes-128-gcm', password: 'abc' }]);
    expect(result.stats.skippedCount).toBe(1);
  });
  it('preserves only existing inbounds and cleans native nodes', () => {
    const inbounds = [{ type: 'mixed', tag: 'lan' }];
    const nodes = ['selector', 'urltest', 'direct', 'block', 'dns', 'bypass', 'wireguard'].map(type => ({ type }));
    const node = { type: 'http', tag: 'a', server: 'a.example', server_port: 1234 };
    const result = convertSubscription(JSON.stringify({ inbounds: [{ tag: 'bad' }], outbounds: [...nodes,
      { ...node, note: 'x', _sing_sub: {}, domain_strategy: 'ipv4_only', sniff: true }] }), '', inbounds);
    expect(result).toMatchObject({ inbounds, stats: { skippedCount: 7 } });
    expect(result.outbounds).toEqual([node]);
    expect(convertSubscription(JSON.stringify([node])).outbounds).toEqual([node]);
  });
  it('merges ten outbounds without inheriting provider DNS or local dial settings', async () => {
    const nodes = Array.from({ length: 10 }, (_, i) => ({
      tag: 'node-' + i, type: 'vless', uuid, server: 'proxy.example', server_port: 443,
      tls: { enabled: true, server_name: 'edge.example', utls: { enabled: true, fingerprint: 'chrome' } },
      transport: { type: 'ws', path: '/edge', headers: { Host: 'edge.example', note: ['a', 'b'] } },
    }));
    const raw = JSON.stringify({ dns: { servers: [{ type: 'local', tag: 'local' }] },
      outbounds: nodes.map(node => ({
        ...node, domain_resolver: { server: 'local', strategy: 'prefer_ipv6' },
        bind_interface: 'eth0', routing_mark: 666, tcp_fast_open: true, network_strategy: 'fallback',
        tls: { ...node.tls, extra: true, utls: { ...node.tls.utls, extra: true } },
        transport: { ...node.transport, extra: true, service_name: 'grpc-only' },
      })),
    });
    const converted = convertSubscription(raw);
    const dns = { servers: ['dns-direct', 'dns-proxy', 'dns-jp'].map(tag => ({ type: 'local', tag })) };
    const route = { default_domain_resolver: 'dns-direct' };
    const group = { type: 'selector', tag: 'proxy', outbounds: [] };
    const config = await buildProfile({
      name: 'test', templateUrl: 'template', nodesPaths: ['nodes'], inboundRules: [], rules: [{ group: 'proxy', filters: [] }],
    }, {
      loadTemplate: async () => ({ dns, route, outbounds: [group] }),
      loadRepoJson: async () => converted,
    });
    expect(JSON.parse(config)).toEqual({ dns, route, outbounds: [{ ...group, outbounds: nodes.map(n => n.tag) }, ...nodes] });
  });

  it('skips dependent connections without turning them into direct connections', () => {
    const proxy = { type: 'http', server: 'a.example', server_port: 443 };
    const result = convertSubscription(JSON.stringify([
      { ...proxy, detour: 'parent' }, { ...proxy, tls: { enabled: true, client_key_path: '/key' } },
      { ...proxy, domain_resolver: 'local' },
    ]));
    expect(result.outbounds).toEqual([{ ...proxy, tag: proxy.server }]);
    expect(result.stats.skippedCount).toBe(2);
    expect(() => convertSubscription('proxies: [{type: http, server: a.example, port: 443, dialer-proxy: parent}]'))
      .toThrow('REMOTE_EMPTY');
  });

  it('rejects empty or invalid results without echoing input', () => {
    for (const input of ['[]', 'proxies: [', 'not-a-subscription', ...['vless','vmess','trojan','ss','hy2','tuic','anytls','socks','http'].map(type => type + '://bad:99999')]) {
      expect(() => convertSubscription(input)).toThrow('REMOTE_EMPTY');
    }
  });
  it('rejects unsafe or invalid nodes but preserves protocol maps', () => {
    const proxy = { type: 'http', server: 'host.example', server_port: 443 };
    const result = convertSubscription(JSON.stringify([
      { ...proxy, tag: 'valid', extra: 2, headers: { note: 'business', _sing_sub: 'value' } },
      { ...proxy, tls: 'on' }, { ...proxy, server: 'http://bad/secret' },
      { ...proxy, type: 'trojan', tls: { enabled: true } },
      { ...proxy, type: 'tuic', password: 'p', uuid: 'v4-token' },
      { ...proxy, type: 'vmess', uuid, security: 'bad' },
      { ...proxy, type: 'shadowsocks', method: 'unknown', password: 'p' },
      { ...proxy, type: 'vless', uuid, transport: { type: 'xhttp' } },
    ]));
    expect(result.outbounds).toEqual([{ ...proxy, tag: 'valid', headers: { note: 'business', _sing_sub: 'value' } }]);
    expect(result.stats.skippedCount).toBe(7);
  });

  it('maps Mihomo TLS and transport options and skips malformed Reality keys', () => {
    const { outbounds } = convertSubscription(JSON.stringify({ proxies: [
      { type: 'vless', name: 'ws', uuid, server: 'a.example', port: 443, tls: true, servername: 's.example',
        network: 'ws', 'ws-opts': { path: '/edge', headers: { Host: 'h.example' } }, 'client-fingerprint': 'chrome' },
      { type: 'vless', uuid, server: 'a.example', port: 443, 'reality-opts': { 'public-key': 'bad' } },
      { type: 'hysteria2', name: 'hy', server: 'a.example', port: 443, password: 'p', up: '25 Mbps' },
    ] }));
    expect(outbounds).toHaveLength(2);
    expect(outbounds[0]).toMatchObject({ tls: { server_name: 's.example', utls: { fingerprint: 'chrome' } },
      transport: { type: 'ws', path: '/edge', headers: { Host: 'h.example' } } });
    expect(outbounds[1]).toMatchObject({ type: 'hysteria2', up_mbps: 25 });
  });

  it.each(['hy2', 'hysteria2', 'trojan', 'anytls'])('retains full URI authentication for %s', scheme => {
    const port = scheme === 'hy2' || scheme === 'hysteria2' ? '' : ':8443';
    const { outbounds } = convertSubscription(scheme + '://user:p%40ss%3Aword@proxy.example' + port);
    expect(outbounds[0]).toMatchObject({ password: 'user:p@ss:word', server_port: port ? 8443 : 443 });
  });

  it('normalizes optional Hysteria2 rates and ignores disabled obfuscation', () => {
    const { outbounds } = convertSubscription([
      'hy2://p@a.example:443?obfs=none&up=15000000bps&down=20000Kbps',
      'hysteria2://p@b.example:443?up=1.5Gbps&down=12%20Mbps',
      'hy2://p@c.example:443?up=bad&down=-1',
    ].join('\n'));
    expect(outbounds).toHaveLength(3);
    expect(outbounds[0]).toMatchObject({ up_mbps: 15, down_mbps: 20 });
    expect(outbounds[0]).not.toHaveProperty('obfs');
    expect(outbounds[1]).toMatchObject({ up_mbps: 1500, down_mbps: 12 });
    expect(outbounds[2]).not.toHaveProperty('up_mbps');
    expect(outbounds[2]).not.toHaveProperty('down_mbps');
  });

  it('allows passwordless TUIC v5 while retaining UUID and TLS checks', () => {
    const raw = { type: 'tuic', uuid, server: 'a.example', server_port: 443, tls: { enabled: true } };
    for (const input of ['tuic://' + uuid + '@a.example:443', JSON.stringify([{ ...raw, password: '' }]),
      JSON.stringify({ proxies: [{ type: 'tuic', server: 'a.example', port: 443, uuid }] })]) {
      const { outbounds } = convertSubscription(input);
      expect(outbounds[0]).toMatchObject(raw);
      expect(outbounds[0]).not.toHaveProperty('password');
    }
    expect(() => convertSubscription('tuic://bad@a.example:443')).toThrow('REMOTE_EMPTY');
  });

  it('rejects ECH file paths while retaining inline configuration', () => {
    const node = { type: 'http', server: 'a.example', server_port: 443 };
    const tls = { enabled: true, ech: { enabled: true, config: ['inline'] } };
    const result = convertSubscription(JSON.stringify([
      { ...node, tls: { enabled: true, ech: { config_path: '/tmp/example' } } }, { ...node, tls },
    ]));
    expect(result.stats).toEqual({ nodeCount: 1, skippedCount: 1 });
    expect(result.outbounds[0].tls).toEqual(tls);
  });
  it('parses only safe nonnegative usage counters', () => {
    expect(parseUserInfo('upload=12; download=20; total=100; expire=1234; private=3')).toEqual({ upload: 12, download: 20, total: 100, expire: 1234 });
    expect(parseUserInfo('total=-1;expire=oops')).toBeUndefined();
  });

  it('handles Clash hysteria2 port-hopping entries without a single port field', () => {
    const { outbounds } = convertSubscription(JSON.stringify({
      proxies: [{ name: 'hy-hop', type: 'hysteria2', server: 'hy.example', ports: '20000-40000', password: 'pw' }],
    }));
    expect(outbounds).toHaveLength(1);
    expect(outbounds[0]).toMatchObject({ type: 'hysteria2', tag: 'hy-hop', server: 'hy.example', server_ports: ['20000:40000'] });
    expect(outbounds[0]).not.toHaveProperty('server_port');
  });
});
