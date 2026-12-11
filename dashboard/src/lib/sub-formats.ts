import { serverConfig } from './server-config';
import { OWN_LINK, linkable, type LinkServer, type OtherServer } from './link-server';

const BRAND = serverConfig.brandName;

// ── Proxy object builders ─────────────────────────────────────────────────────

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ProxyMap = Record<string, any>;

function clashProxy(protocol: string, uuid: string, name: string, email: string, s: LinkServer = OWN_LINK): ProxyMap | null {
  const user = email.split('@')[0] || email;
  switch (protocol) {
    case 'vless-reality':
      return {
        name, type: 'vless',
        server: s.ip, port: s.port, uuid,
        flow: 'xtls-rprx-vision',
        tls: true, servername: s.sni,
        'reality-opts': { 'public-key': s.pbk, 'short-id': s.sid },
        'client-fingerprint': 'chrome',
      };
    case 'vmess-ws-tls':
      return {
        name, type: 'vmess',
        server: s.domain, port: s.port, uuid, alterId: 0, cipher: 'auto',
        tls: true, servername: s.domain, 'client-fingerprint': 'chrome',
        'ws-opts': { path: '/vmess-ws', headers: { Host: s.domain } },
      };
    case 'vmess-grpc-tls':
      return {
        name, type: 'vmess',
        server: s.domain, port: s.port, uuid, alterId: 0, cipher: 'auto',
        tls: true, servername: s.domain, network: 'grpc',
        'grpc-opts': { 'grpc-service-name': 'vmess-grpc' },
      };
    case 'trojan-tls':
      return {
        name, type: 'trojan',
        server: s.ip, port: 2053, password: uuid,
        sni: s.domain, 'client-fingerprint': 'chrome', 'skip-cert-verify': true,
      };
    case 'trojan-ws-tls':
      return {
        name, type: 'trojan',
        server: s.domain, port: s.port, password: uuid,
        sni: s.domain, 'client-fingerprint': 'chrome',
        'ws-opts': { path: '/trojan-ws', headers: { Host: s.domain } },
      };
    case 'vless-ws-tls':
      return {
        name, type: 'vless',
        server: s.domain, port: s.port, uuid,
        tls: true, servername: s.domain, 'client-fingerprint': 'chrome',
        'ws-opts': { path: '/vless-ws', headers: { Host: s.domain } },
      };
    case 'vless-grpc-tls':
      return {
        name, type: 'vless',
        server: s.domain, port: s.port, uuid,
        tls: true, servername: s.domain, network: 'grpc',
        'grpc-opts': { 'grpc-service-name': 'vless-grpc' },
      };
    case 'shadowsocks':
      return {
        name, type: 'ss',
        server: s.ip, port: 8388,
        cipher: 'chacha20-ietf-poly1305', password: uuid,
      };
    case 'hysteria2':
      return {
        name, type: 'hysteria2',
        server: s.ip, port: 2096, password: `${user}:${uuid}`,
        sni: s.domain,
      };
    // ── New transports ────────────────────────────────────────────────────────
    // XHTTP: supported by Mihomo (Clash.Meta) as the `xhttp` network type.
    case 'vless-xhttp-tls':
      return {
        name, type: 'vless',
        server: s.domain, port: s.port, uuid,
        tls: true, servername: s.domain, 'client-fingerprint': 'chrome',
        network: 'xhttp',
        'xhttp-opts': { path: '/vless-xhttp', host: s.domain, mode: 'auto' },
      };
    case 'vmess-xhttp-tls':
      return {
        name, type: 'vmess',
        server: s.domain, port: s.port, uuid, alterId: 0, cipher: 'auto',
        tls: true, servername: s.domain, 'client-fingerprint': 'chrome',
        network: 'xhttp',
        'xhttp-opts': { path: '/vmess-xhttp', host: s.domain, mode: 'auto' },
      };
    // ── Intentionally NOT emitted for Clash ───────────────────────────────────
    //  - *-httpupgrade: Mihomo lists httpupgrade as unsupported and has an open
    //    bug (#2609) where such nodes fail silently. SingBox-only; see below.
    //  - *-mkcp: mKCP is a V2Ray/Xray-native transport not implemented in
    //    Mihomo. Only Xray-core clients can use it; they get the raw URI.
    //  - http / socks / dokodemo: local/tunnel inbounds with no client-side
    //    outbound representation. Skip in every format.
    //  - wireguard: kernel VPN served via /api/wg-config, not a proxy outbound.
    default:
      return null;
  }
}

function singboxOutbound(protocol: string, uuid: string, name: string, email: string, s: LinkServer = OWN_LINK): ProxyMap | null {
  const user = email.split('@')[0] || email;
  const tlsBase = (sni: string) => ({
    enabled: true,
    server_name: sni,
    utls: { enabled: true, fingerprint: 'chrome' },
  });

  switch (protocol) {
    case 'vless-reality':
      return {
        type: 'vless', tag: name,
        server: s.ip, server_port: s.port, uuid,
        flow: 'xtls-rprx-vision',
        tls: {
          ...tlsBase(s.sni),
          reality: { enabled: true, public_key: s.pbk, short_id: s.sid },
        },
      };
    case 'vmess-ws-tls':
      return {
        type: 'vmess', tag: name,
        server: s.domain, server_port: s.port, uuid, alter_id: 0,
        transport: { type: 'ws', path: '/vmess-ws', headers: { Host: s.domain } },
        tls: tlsBase(s.domain),
      };
    case 'vmess-grpc-tls':
      return {
        type: 'vmess', tag: name,
        server: s.domain, server_port: s.port, uuid, alter_id: 0,
        transport: { type: 'grpc', service_name: 'vmess-grpc' },
        tls: tlsBase(s.domain),
      };
    case 'trojan-tls':
      return {
        type: 'trojan', tag: name,
        server: s.ip, server_port: 2053, password: uuid,
        tls: { ...tlsBase(s.domain), insecure: true },
      };
    case 'trojan-ws-tls':
      return {
        type: 'trojan', tag: name,
        server: s.domain, server_port: s.port, password: uuid,
        transport: { type: 'ws', path: '/trojan-ws', headers: { Host: s.domain } },
        tls: tlsBase(s.domain),
      };
    case 'vless-ws-tls':
      return {
        type: 'vless', tag: name,
        server: s.domain, server_port: s.port, uuid,
        transport: { type: 'ws', path: '/vless-ws', headers: { Host: s.domain } },
        tls: tlsBase(s.domain),
      };
    case 'vless-grpc-tls':
      return {
        type: 'vless', tag: name,
        server: s.domain, server_port: s.port, uuid,
        transport: { type: 'grpc', service_name: 'vless-grpc' },
        tls: tlsBase(s.domain),
      };
    case 'shadowsocks':
      return {
        type: 'shadowsocks', tag: name,
        server: s.ip, server_port: 8388,
        method: 'chacha20-ietf-poly1305', password: uuid,
      };
    case 'hysteria2':
      return {
        type: 'hysteria2', tag: name,
        server: s.ip, server_port: 2096,
        auth: `${user}:${uuid}`,
        tls: tlsBase(s.domain),
      };
    // ── New transports ────────────────────────────────────────────────────────
    // XHTTP: supported by sing-box as the `xhttp` V2Ray-transport type.
    case 'vless-xhttp-tls':
      return {
        type: 'vless', tag: name,
        server: s.domain, server_port: s.port, uuid,
        transport: { type: 'xhttp', path: '/vless-xhttp', host: s.domain },
        tls: tlsBase(s.domain),
      };
    case 'vmess-xhttp-tls':
      return {
        type: 'vmess', tag: name,
        server: s.domain, server_port: s.port, uuid, alter_id: 0,
        transport: { type: 'xhttp', path: '/vmess-xhttp', host: s.domain },
        tls: tlsBase(s.domain),
      };
    // HTTPUpgrade: supported by sing-box as the `httpupgrade` V2Ray-transport
    // type. (Mihomo support is broken — see clashProxy() note — SingBox only.)
    case 'vless-httpupgrade':
      return {
        type: 'vless', tag: name,
        server: s.domain, server_port: s.port, uuid,
        transport: { type: 'httpupgrade', path: '/vless-hu', host: s.domain },
        tls: tlsBase(s.domain),
      };
    case 'vmess-httpupgrade':
      return {
        type: 'vmess', tag: name,
        server: s.domain, server_port: s.port, uuid, alter_id: 0,
        transport: { type: 'httpupgrade', path: '/vmess-hu', host: s.domain },
        tls: tlsBase(s.domain),
      };
    // ── Intentionally NOT emitted for sing-box ─────────────────────────────────
    //  - *-mkcp: sing-box does not implement mKCP as a V2Ray transport (it has
    //    its own QUIC-based transports only). Xray-core-only; raw URI covers it.
    //  - http / socks / dokodemo: local/tunnel inbounds; no client-side outbound.
    //  - wireguard: kernel VPN served via /api/wg-config, not a proxy outbound.
    default:
      return null;
  }
}

// ── Protocol display names ────────────────────────────────────────────────────

const PROTO_LABEL: Record<string, string> = {
  'vless-reality': 'Reality',
  'vmess-ws-tls': 'VMess WS',
  'vmess-grpc-tls': 'VMess gRPC',
  'trojan-tls': 'Trojan TLS',
  'trojan-ws-tls': 'Trojan WS',
  'vless-ws-tls': 'VLESS WS',
  'vless-grpc-tls': 'VLESS gRPC',
  'shadowsocks': 'Shadowsocks',
  'hysteria2': 'Hysteria2',
  'vless-xhttp-tls': 'VLESS XHTTP',
  'vmess-xhttp-tls': 'VMess XHTTP',
  'vless-httpupgrade': 'VLESS HTTPUpgrade',
  'vmess-httpupgrade': 'VMess HTTPUpgrade',
  'vless-mkcp': 'VLESS mKCP',
  'vmess-mkcp': 'VMess mKCP',
};

// ── YAML serializer (no external dep) ────────────────────────────────────────

function toYaml(value: unknown, indent = 0): string {
  const pad = ' '.repeat(indent);
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') {
    // Quote strings that contain special YAML chars or look ambiguous
    if (/[:#\[\]{}&*!|>'"%@`,]/.test(value) || value.includes('\n') || value === '') {
      return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
    }
    return value;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    return value.map(v => `${pad}- ${toYaml(v, indent + 2).trimStart()}`).join('\n');
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined);
    if (entries.length === 0) return '{}';
    return entries.map(([k, v]) => {
      const rendered = toYaml(v, indent + 2);
      if (typeof v === 'object' && v !== null && !Array.isArray(v)) {
        return `${pad}${k}:\n${rendered}`;
      }
      // A list always starts on its own line: "key: - item" is not valid YAML.
      if (Array.isArray(v) && v.length > 0) {
        return `${pad}${k}:\n${rendered}`;
      }
      return `${pad}${k}: ${rendered}`;
    }).join('\n');
  }
  return String(value);
}

// ── Stable profile: routes in a fixed order, one entry per route ─────────────

// The order a client should try the routes in. The three WebSocket entries go
// through the same CDN route, so a stable profile offers one of them: several
// equal entries only give the client something to move between.
const STABLE_RANK = [
  'vless-reality', 'vless-ws-tls', 'trojan-ws-tls', 'vmess-ws-tls',
  'trojan-tls', 'shadowsocks', 'hysteria2',
];
const CDN_WS = new Set(['vless-ws-tls', 'trojan-ws-tls', 'vmess-ws-tls']);

export function stableProtocols(protocols: string[]): string[] {
  const ranked = STABLE_RANK.filter(p => protocols.includes(p));
  const rest = protocols.filter(p => !STABLE_RANK.includes(p));
  let cdnSeen = false;
  return [...ranked, ...rest].filter(p => {
    if (!CDN_WS.has(p)) return true;
    if (cdnSeen) return false;
    cdnSeen = true;
    return true;
  });
}

// A latency test the client runs through each route. With this tolerance a
// sing-box "urltest" group keeps the route it is on while that route passes
// the test, and otherwise takes the first route in order that passes: it moves
// when a route stops working, not when another one is faster. The value stays
// far below 65535 because the client adds it to a 16-bit delay.
const STABLE_TEST_URL = 'http://www.gstatic.com/generate_204';
const STABLE_TOLERANCE_MS = 30000;

// ── Public formatters ─────────────────────────────────────────────────────────

/** Formatter options: `others` are the other servers that carry the same key. */
export interface ProfileOptions { stable?: boolean; others?: OtherServer[] }

// The entries of the other servers, named "<server> · <route>". A name used
// twice would make a client refuse the whole profile, so a repeat gets a number.
function otherEntries(
  opts: ProfileOptions, taken: string[],
  build: (protocol: string, name: string, link: LinkServer) => ProxyMap | null,
): ProxyMap[] {
  const used = new Set(taken);
  const out: ProxyMap[] = [];
  for (const o of opts.others ?? []) {
    const list = (opts.stable ? stableProtocols(o.protocols) : o.protocols).filter(p => linkable(p, o.link));
    for (const p of list) {
      let name = `${o.label} · ${PROTO_LABEL[p] ?? p}`;
      for (let i = 2; used.has(name); i++) name = `${o.label} · ${PROTO_LABEL[p] ?? p} (${i})`;
      const entry = build(p, name, o.link);
      if (entry) { used.add(name); out.push(entry); }
    }
  }
  return out;
}

export function toClashYaml(
  protocolList: string[],
  uuid: string,
  displayName: string,
  email: string,
  opts: ProfileOptions = {},
): string {
  const protocols = opts.stable ? stableProtocols(protocolList) : protocolList;
  const proxies = protocols
    .map(p => clashProxy(p, uuid, `${PROTO_LABEL[p] ?? p}`, email))
    .filter((p): p is ProxyMap => p !== null);
  proxies.push(...otherEntries(opts, proxies.map(p => p.name as string), (p, name, link) => clashProxy(p, uuid, name, email, link)));

  if (proxies.length === 0) return '# No supported protocols for Clash format\n';

  const proxyNames = proxies.map(p => p.name as string);

  const doc = {
    'mixed-port': 7890,
    'allow-lan': false,
    mode: 'rule',
    'log-level': 'info',
    'external-controller': '127.0.0.1:9090',
    proxies,
    'proxy-groups': opts.stable
      ? [
        // "fallback": the first route in order that passes the test.
        { name: '🚀 Proxy', type: 'select', proxies: ['🛟 Failover', ...proxyNames] },
        { name: '🛟 Failover', type: 'fallback', proxies: proxyNames, url: STABLE_TEST_URL, interval: 60 },
      ]
      : [
        { name: '🚀 Proxy', type: 'select', proxies: ['DIRECT', ...proxyNames] },
        { name: '🔄 Auto', type: 'url-test', proxies: proxyNames, url: 'http://www.gstatic.com/generate_204', interval: 300 },
      ],
    rules: ['GEOIP,CN,DIRECT', 'MATCH,🚀 Proxy'],
  };

  return (
    `# ${BRAND} — Clash.Meta config for ${displayName}\n` +
    `# Generated ${new Date().toISOString().slice(0, 10)}\n` +
    `# Requires Mihomo (Clash.Meta) for VLESS/Reality support\n\n` +
    toYaml(doc) + '\n'
  );
}

export function toSingBoxJson(
  protocolList: string[],
  uuid: string,
  displayName: string,
  email: string,
  opts: ProfileOptions = {},
): string {
  const protocols = opts.stable ? stableProtocols(protocolList) : protocolList;
  const outbounds: ProxyMap[] = protocols
    .map(p => singboxOutbound(p, uuid, `${PROTO_LABEL[p] ?? p}`, email))
    .filter((p): p is ProxyMap => p !== null);
  outbounds.push(...otherEntries(opts, outbounds.map(o => o.tag as string), (p, name, link) => singboxOutbound(p, uuid, name, email, link)));

  if (outbounds.length === 0) {
    return JSON.stringify({ outbounds: [] }, null, 2);
  }

  const tags = outbounds.map(o => o.tag as string);

  // Stable profile: only the routes and the rule. The client app supplies its
  // own DNS, tunnel and routing, and newer client engines refuse the older
  // form of those sections. Plain JSON: not every client accepts comment lines.
  if (opts.stable) {
    return JSON.stringify({
      outbounds: [
        { type: 'selector', tag: 'Archie', outbounds: ['Archie failover', ...tags], default: 'Archie failover' },
        { type: 'urltest', tag: 'Archie failover', outbounds: tags, url: STABLE_TEST_URL, interval: '1m', tolerance: STABLE_TOLERANCE_MS, interrupt_exist_connections: false },
        ...outbounds,
      ],
    }, null, 2) + '\n';
  }

  const doc = {
    log: { level: 'info' },
    dns: {
      servers: [
        { tag: 'remote', address: 'tls://1.1.1.1' },
        { tag: 'local', address: '223.5.5.5', detour: 'direct' },
      ],
      rules: [{ geosite: 'cn', server: 'local' }],
    },
    inbounds: [
      { type: 'tun', tag: 'tun-in', inet4_address: '172.19.0.1/30', auto_route: true, strict_route: true, sniff: true },
    ],
    outbounds: [
      { type: 'selector', tag: 'proxy', outbounds: ['auto', ...tags] },
      { type: 'urltest', tag: 'auto', outbounds: tags, url: 'http://www.gstatic.com/generate_204', interval: '5m' },
      ...outbounds,
      { type: 'direct', tag: 'direct' },
      { type: 'block', tag: 'block' },
    ],
    route: {
      rules: [
        { geosite: 'cn', outbound: 'direct' },
        { geoip: 'cn', outbound: 'direct' },
      ],
      final: 'proxy',
      auto_detect_interface: true,
    },
  };

  return (
    `// ${BRAND} — sing-box config for ${displayName}\n` +
    `// Generated ${new Date().toISOString().slice(0, 10)}\n` +
    JSON.stringify(doc, null, 2) + '\n'
  );
}
