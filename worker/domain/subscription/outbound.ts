import { z } from 'zod';

const string = z.string();
const strings = z.union([string, z.array(string)]);
const flag = z.boolean().optional();
const count = z.int().nonnegative().optional();
const headers = z.record(string, strings).optional();
const forbidden = z.never().optional();

const tls = z.object({
  enabled: z.boolean(), server_name: string.optional(), disable_sni: flag, insecure: flag,
  alpn: strings.optional(), min_version: string.optional(), max_version: string.optional(), cipher_suites: strings.optional(),
  certificate: strings.optional(), certificate_public_key_sha256: strings.optional(),
  client_certificate: strings.optional(), client_key: strings.optional(),
  certificate_path: forbidden, client_certificate_path: forbidden, client_key_path: forbidden,
  ech: z.object({ enabled: flag, config: strings.optional(), config_path: forbidden }).optional(),
  utls: z.object({ enabled: flag, fingerprint: string.optional() }).optional(),
  reality: z.discriminatedUnion('enabled', [
    z.object({ enabled: z.literal(false) }),
    z.object({ enabled: z.literal(true), public_key: string.regex(/^[0-9A-Za-z_-]{43}$/),
      short_id: string.regex(/^(?:[0-9a-f]{2}){0,8}$/i).optional() }),
  ]).optional(),
});
const requiredTLS = tls.extend({ enabled: z.literal(true) });
const path = string.optional();
const transport = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ws'), path, headers, max_early_data: count, early_data_header_name: string.optional() }),
  z.object({ type: z.literal('http'), path, headers, host: strings.optional(), method: string.optional() }),
  z.object({ type: z.literal('httpupgrade'), path, headers, host: string.optional() }),
  z.object({ type: z.literal('grpc'), service_name: string.optional() }),
  z.object({ type: z.literal('quic') }),
]).optional();
const multiplex = z.object({
  enabled: flag, protocol: z.enum(['smux', 'yamux', 'h2mux']).optional(), padding: flag,
  max_connections: count, min_streams: count, max_streams: count,
  brutal: z.object({ enabled: flag, up_mbps: count, down_mbps: count }).optional(),
}).optional();
const udp_over_tcp = z.union([z.boolean(), z.object({ enabled: flag, version: z.literal([1, 2]).optional() })]).optional();

const methods = z.enum([
  'none', 'aes-128-gcm', 'aes-192-gcm', 'aes-256-gcm', 'chacha20-ietf-poly1305', 'xchacha20-ietf-poly1305',
  '2022-blake3-aes-128-gcm', '2022-blake3-aes-256-gcm', '2022-blake3-chacha20-poly1305',
  'aes-128-ctr', 'aes-192-ctr', 'aes-256-ctr', 'aes-128-cfb', 'aes-192-cfb', 'aes-256-cfb', 'rc4-md5', 'chacha20-ietf', 'xchacha20',
]);

const port = z.int().min(1).max(65535);
const portRange = string.refine(value => {
  if (!/^\d{1,5}:\d{1,5}$/.test(value)) return false;
  const [start, end] = value.split(':').map(Number);
  return start > 0 && start <= end && end <= 65535;
});
const base = {
  tag: string.optional(), server: string.regex(/^[^\s/?#@\\]+$/), server_port: port,
  // Dropping a chain dependency would silently turn a proxied connection into a direct one.
  detour: forbidden,
};
const uuid = z.guid();
const password = string.min(1);
const auth = { username: string.optional(), password: string.optional() };
const network = z.enum(['tcp', 'udp']).optional();
const packet_encoding = z.enum(['', 'packetaddr', 'xudp']).optional();
const stream = { ...base, network, multiplex, transport };

// Object schemas project known fields at each level. Only HTTP headers have arbitrary keys.
const outbound = z.discriminatedUnion('type', [
  z.object({ ...stream, type: z.literal('vless'), uuid, tls: tls.optional(), packet_encoding,
    flow: z.enum(['', 'xtls-rprx-vision']).optional() }),
  z.object({ ...stream, type: z.literal('vmess'), uuid, tls: tls.optional(), packet_encoding,
    security: z.enum(['auto', 'none', 'zero', 'aes-128-cfb', 'aes-128-gcm', 'chacha20-poly1305']).optional(),
    alter_id: count, global_padding: flag, authenticated_length: flag }),
  z.object({ ...stream, type: z.literal('trojan'), password, tls: requiredTLS }),
  z.object({ ...base, type: z.literal('shadowsocks'), password, method: methods, network, multiplex, udp_over_tcp,
    plugin: z.enum(['obfs-local', 'v2ray-plugin']).optional(), plugin_opts: string.optional() }),
  z.object({ ...base, type: z.literal('hysteria2'), password, tls: requiredTLS, network,
    server_port: port.optional(), server_ports: z.union([portRange, z.array(portRange)]).optional(),
    hop_interval: string.optional(), hop_interval_max: string.optional(),
    up_mbps: count, down_mbps: count, realm: forbidden,
    obfs: z.object({ type: z.literal('salamander'), password }).optional() }),
  z.object({ ...base, type: z.literal('tuic'), uuid, password: string.optional(), tls: requiredTLS, network,
    congestion_control: z.enum(['cubic', 'new_reno', 'bbr']).optional(),
    udp_relay_mode: z.enum(['native', 'quic']).optional(), udp_over_stream: flag, zero_rtt_handshake: flag }),
  z.object({ ...base, type: z.literal('anytls'), password, tls: requiredTLS }),
  z.object({ ...base, type: z.literal('socks'), ...auth, version: z.enum(['4', '4a', '5']).optional(), network, udp_over_tcp }),
  z.object({ ...base, type: z.literal('http'), ...auth, path, headers, tls: tls.optional() }),
]);

export function rebuildOutbound(source: unknown) {
  const node = outbound.safeParse(source).data;
  if (node?.type === 'hysteria2' && !node.server_port && !node.server_ports?.length) return;
  if (node?.type === 'vless' && node.flow && (!node.tls?.enabled || node.transport || node.multiplex?.enabled)) return;
  if (node?.type === 'tuic' && !node.password) delete node.password;
  return node;
}
