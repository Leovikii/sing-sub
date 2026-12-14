import { createTagAllocator } from '../../../shared/node-tags';
import { parse } from 'yaml';

type Fields = Record<string, unknown>;
const aliases = new Map([['ss', 'shadowsocks'], ['hy2', 'hysteria2'], ['socks5', 'socks'], ['https', 'http']]);
const mandatoryTLS = new Set(['trojan', 'hysteria2', 'tuic', 'anytls']);
const text = (value: unknown) => typeof value === 'string' ? value : '';
const object = (value: unknown): Fields => value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : {};
const enabled = (value: unknown) => [true, 'true', '1', 1, 'tls', 'reality'].some(flag => flag === value);
const list = (value: unknown) => Array.isArray(value) ? value.filter(v => typeof v === 'string') : text(value).split(',').filter(Boolean);

function decode(value: string) {
  const raw = atob(value.replace(/-/g, '+').replace(/_/g, '/'));
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(Uint8Array.from(raw, c => c.charCodeAt(0)));
}

function parseLink(line: string): Fields {
  const separator = line.indexOf('://');
  if (separator < 1) throw new Error();
  const scheme = line.slice(0, separator).toLowerCase();
  const body = line.slice(separator + 3);
  if (!body) throw new Error();
  if (scheme === 'vmess' && !body.includes('@')) {
    const v = object(JSON.parse(decode(body.split('#')[0])));
    return { ...v, type: scheme, name: v.ps, server: v.add, uuid: v.id, network: v.net, cipher: v.scy, alterId: v.aid,
      serviceName: v.path };
  }
  let url = new URL(line);
  const query = Object.fromEntries(url.searchParams);
  if (scheme === 'ss' && !body.includes('@')) {
    const decoded = decode(decodeURIComponent(body.split(/[?#]/)[0]));
    const index = decoded.lastIndexOf('@');
    if (index < 0) throw new Error();
    url = new URL('ss://' + encodeURIComponent(decoded.slice(0, index)) + decoded.slice(index) + url.hash);
  }
  const username = decodeURIComponent(url.username);
  const password = decodeURIComponent(url.password);
  const result: Fields = {
    ...query, type: scheme, name: decodeURIComponent(url.hash.slice(1)), server: url.hostname.replace(/^\[|\]$/g, ''),
    port: url.port || (scheme === 'http' ? 80 : ['https', 'hy2', 'hysteria2'].includes(scheme) ? 443 : 0),
    network: query.type ?? query.network, tls: scheme === 'https' || enabled(query.security) || enabled(query.tls),
    uuid: username, username,
    password: ['hy2', 'hysteria2', 'trojan', 'anytls'].includes(scheme)
      ? (password ? username + ':' + password : username) : password,
  };
  if (scheme === 'ss') {
    const auth = password ? username + ':' + password : username.includes(':') ? username : decode(username);
    const colon = auth.indexOf(':');
    if (colon < 1) throw new Error();
    result.cipher = auth.slice(0, colon);
    result.password = auth.slice(colon + 1);
  }
  return result;
}

function tlsOptions(source: Fields, type: string) {
  const reality = object(source['reality-opts']);
  const key = text(source.pbk ?? reality['public-key']);
  if ((source.security === 'reality' || source['reality-opts']) && !key) throw new Error();
  if (!mandatoryTLS.has(type) && !enabled(source.tls) && !key) return;
  const tls: Fields = { enabled: true };
  const sni = text(source.sni || source.servername || source.peer);
  if (sni) tls.server_name = sni;
  if (enabled(source.insecure ?? source.allowInsecure ?? source['skip-cert-verify'])) tls.insecure = true;
  const alpn = list(source.alpn);
  if (alpn.length) tls.alpn = alpn;
  const fp = text(source.fp ?? source['client-fingerprint']);
  if (key || fp) tls.utls = { enabled: true, fingerprint: fp || 'chrome' };
  if (key) tls.reality = { enabled: true, public_key: key, short_id: text(source.sid ?? reality['short-id']) };
  return tls;
}

function transport(source: Fields) {
  const network = text(source.network);
  if (!network || network === 'tcp') return;
  if (!['ws', 'grpc', 'http', 'h2', 'httpupgrade'].includes(network)) throw new Error();
  const opts = object(source[network + '-opts']);
  if (network === 'grpc') return { type: network, service_name: text(source.serviceName ?? opts['grpc-service-name']) };
  const path = list(opts.path ?? source.path)[0] || '/';
  const host = list(opts.host ?? object(opts.headers).Host ?? source.host);
  if (network === 'ws') return { type: network, path, headers: { ...object(opts.headers), ...(host.length ? { Host: host[0] } : {}) } };
  if (network === 'httpupgrade') return { type: network, path, ...(host.length ? { host: host[0] } : {}) };
  return { type: 'http', path, ...(host.length ? { host } : {}) };
}

function rateMbps(value: unknown) {
  if (typeof value !== 'string' && typeof value !== 'number') return;
  const match = /^(\d+(?:\.\d+)?)\s*([kmg]?bps)?$/i.exec(String(value).trim());
  if (!match) return;
  const unit = match[2]?.toLowerCase();
  const scale = unit === 'bps' ? 1e-6 : unit === 'kbps' ? 1e-3 : unit === 'gbps' ? 1000 : 1;
  const rate = Math.round(Number(match[1]) * scale);
  return Number.isSafeInteger(rate) && rate > 0 ? rate : undefined;
}

function fromProxy(source: Fields): Fields {
  const scheme = text(source.type);
  const type = aliases.get(scheme) ?? scheme;
  const node: Fields = { type, tag: source.name, server: source.server, server_port: Number(source.port) };
  const tls = tlsOptions(source, type);
  if (tls && !['socks', 'shadowsocks'].includes(type)) node.tls = tls;
  if (['vless', 'vmess', 'trojan'].includes(type)) {
    const options = transport(source);
    if (options) node.transport = options;
  }
  if (['vless', 'vmess', 'tuic'].includes(type)) node.uuid = source.uuid;
  if (type === 'vless' && source.flow) node.flow = source.flow;
  if (type === 'vmess') {
    node.security = text(source.cipher ?? source.encryption) || 'auto';
    node.alter_id = Number(source.alterId ?? 0);
  } else if (type === 'http' || type === 'socks') {
    if (source.username) node.username = source.username;
    if (source.password) node.password = source.password;
  } else if (type !== 'vless') node.password = source.password;
  if (type === 'shadowsocks') {
    node.method = source.cipher;
    if (source.plugin) {
      const [plugin, ...options] = text(source.plugin).split(';');
      for (const [key, value] of Object.entries(object(source['plugin-opts']))) {
        if (value !== false) options.push(value === true ? key : key + '=' + value);
      }
      node.plugin = plugin === 'obfs' ? 'obfs-local' : plugin;
      node.plugin_opts = options.join(';');
    }
  }
  if (type === 'hysteria2') {
    if (source.obfs && source.obfs !== 'none') node.obfs = { type: source.obfs, password: source['obfs-password'] };
    for (const key of ['up', 'down']) {
      const rate = rateMbps(source[key + '_mbps'] ?? source[key + 'mbps'] ?? source[key]);
      if (rate !== undefined) node[key + '_mbps'] = rate;
    }
  }
  if (type === 'tuic') {
    const congestion = source.congestion_control ?? source['congestion-controller'];
    if (congestion) node.congestion_control = congestion;
  }
  return node;
}

// sing-box 1.14 outbound option boundaries. Never recursively strip business maps
// such as HTTP headers, or copy arbitrary provider fields into the workspace.
const dial = 'type tag server server_port detour bind_interface inet4_bind_address inet6_bind_address bind_address_no_port routing_mark reuse_addr connect_timeout tcp_fast_open tcp_multi_path disable_tcp_keep_alive tcp_keep_alive tcp_keep_alive_interval udp_fragment domain_resolver network_strategy network_type fallback_network_type fallback_delay';
const quic = 'idle_timeout keep_alive_period initial_packet_size disable_path_mtu_discovery';
const fields = new Map(Object.entries({
  vless: 'uuid flow network multiplex transport packet_encoding tls',
  vmess: 'uuid security alter_id global_padding authenticated_length network packet_encoding multiplex transport tls',
  trojan: 'password network multiplex transport tls',
  shadowsocks: 'method password plugin plugin_opts network udp_over_tcp multiplex',
  hysteria2: 'server_ports hop_interval hop_interval_max up_mbps down_mbps obfs password network bbr_profile brutal_debug disable_chrome_parrot realm tls ' + quic,
  tuic: 'uuid password congestion_control udp_relay_mode udp_over_stream zero_rtt_handshake heartbeat network tls ' + quic,
  anytls: 'password idle_session_check_interval idle_session_timeout min_idle_session client_metadata tls',
  socks: 'version username password network udp_over_tcp',
  http: 'username password path headers tls',
}).map(([type, keys]) => [type, new Set((dial + ' ' + keys).split(' '))]));
const methods = new Set([
  'none', 'aes-128-gcm', 'aes-192-gcm', 'aes-256-gcm', 'chacha20-ietf-poly1305', 'xchacha20-ietf-poly1305',
  '2022-blake3-aes-128-gcm', '2022-blake3-aes-256-gcm', '2022-blake3-chacha20-poly1305',
  'aes-128-ctr', 'aes-192-ctr', 'aes-256-ctr', 'aes-128-cfb', 'aes-192-cfb', 'aes-256-cfb', 'rc4-md5', 'chacha20-ietf', 'xchacha20',
]);

function clean(node: Fields) {
  const keys = fields.get(text(node.type));
  if (!keys) return false;
  for (const key of Object.keys(node)) if (!keys.has(key)) delete node[key];
  if (node.tls !== undefined) {
    const tls = object(node.tls);
    if (typeof tls.enabled !== 'boolean') return false;
    const reality = object(tls.reality);
    if (reality.enabled && (!/^[0-9A-Za-z_-]{43}$/.test(text(reality.public_key)) ||
      !/^(?:[0-9a-f]{2}){0,8}$/i.test(text(reality.short_id)))) return false;
    // Do not allow a subscription to request credentials from local files.
    if (tls.client_key_path || tls.client_certificate_path || tls.certificate_path || Object.hasOwn(object(tls.ech), 'config_path')) return false;
  }
  if (node.transport !== undefined && !['ws', 'grpc', 'http', 'httpupgrade', 'quic'].includes(text(object(node.transport).type))) return false;
  if (node.username !== undefined && typeof node.username !== 'string') return false;
  if (node.password !== undefined && typeof node.password !== 'string') return false;
  return !/[\s/?#@\\]/.test(text(node.server));
}

function validate(node: Fields) {
  const type = text(node.type);
  const port = node.server_port;
  if (!clean(node) || !text(node.server).trim() || typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) return false;
  if (['vless', 'vmess', 'tuic'].includes(type) && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(text(node.uuid))) return false;
  if (type === 'tuic' && !node.password) delete node.password;
  if (['trojan', 'shadowsocks', 'hysteria2', 'anytls'].includes(type) && !text(node.password)) return false;
  if (type === 'shadowsocks' && (!methods.has(text(node.method)) ||
    (node.plugin && !['obfs-local', 'v2ray-plugin'].includes(text(node.plugin))))) return false;
  if (type === 'vmess' && node.security && !['auto', 'none', 'zero', 'aes-128-cfb', 'aes-128-gcm', 'chacha20-poly1305'].includes(text(node.security))) return false;
  if (type === 'tuic' && node.congestion_control && !['cubic', 'new_reno', 'bbr'].includes(text(node.congestion_control))) return false;
  if (type === 'vless' && node.flow && node.flow !== 'xtls-rprx-vision') return false;
  if (mandatoryTLS.has(type) && object(node.tls).enabled !== true) return false;
  if (type === 'hysteria2' && node.obfs && (object(node.obfs).type !== 'salamander' || !text(object(node.obfs).password))) return false;
  return ['up_mbps', 'down_mbps', 'alter_id'].every(key => node[key] === undefined ||
    (Number.isSafeInteger(node[key]) && Number(node[key]) >= 0));
}

function entries(raw: string): { items: unknown[]; native: boolean } {
  if (/^[{[]/.test(raw)) {
    const parsed: unknown = JSON.parse(raw); // Do not import remote inbounds.
    if (Array.isArray(parsed)) return { items: parsed, native: true };
    const { outbounds, proxies } = object(parsed);
    if (Array.isArray(outbounds)) return { items: outbounds, native: true };
    if (Array.isArray(proxies)) return { items: proxies, native: false };
    throw new Error();
  }
  if (/^\s*proxies\s*:/m.test(raw)) {
    const proxies = object(parse(raw, { maxAliasCount: 32, logLevel: 'silent', merge: true })).proxies;
    if (!Array.isArray(proxies)) throw new Error();
    return { items: proxies, native: false };
  }
  const lines = raw.includes('://') ? raw : decode(raw);
  return { items: lines.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#')), native: false };
}

export class EmptySubscriptionError extends Error {
  constructor() { super('REMOTE_EMPTY'); }
}

export function convertSubscription(raw: string, prefix = '', inbounds: unknown[] = []) {
  let input: ReturnType<typeof entries>;
  try { input = entries(raw.trim()); } catch { throw new EmptySubscriptionError(); }
  const outbounds: (Fields & { tag: string })[] = [];
  const allocateTag = createTagAllocator();
  for (const item of input.items) {
    try {
      const node = input.native ? { ...object(item) } : fromProxy(typeof item === 'string' ? parseLink(item) : object(item));
      if (!validate(node)) continue;
      const name = prefix + (text(node.tag).trim() || text(node.server));
      outbounds.push({ ...node, tag: allocateTag(name) });
    } catch { /* Malformed entries never invalidate their siblings. */ }
  }
  if (!outbounds.length) throw new EmptySubscriptionError();
  return { inbounds, outbounds, stats: { nodeCount: outbounds.length, skippedCount: input.items.length - outbounds.length } };
}

export function parseUserInfo(header: string | null) {
  const result: Partial<Record<'upload' | 'download' | 'total' | 'expire', number>> = {};
  for (const part of header?.split(';') ?? []) {
    const [key, value] = part.split('=').map(s => s.trim());
    if ((key === 'upload' || key === 'download' || key === 'total' || key === 'expire') &&
      /^\d+$/.test(value) && Number.isSafeInteger(Number(value))) result[key] = Number(value);
  }
  return Object.keys(result).length ? result : undefined;
}
