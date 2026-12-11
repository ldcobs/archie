import { serverConfig } from './server-config';
import { parseWgServer, type WgServer } from './wireguard';

// ── What a client needs to reach one server ──────────────────────────────────
// The address, the name, the port and the Reality public values of a server.
// None of it is secret: every client link carries it. Servers that share keys
// (lib/nodes.ts) tell each other these values, so each of them can answer a
// key's profile with the routes of all of them.

// wg: the server's WireGuard public key, port and network, when it has WireGuard.
export interface LinkServer { ip: string; domain: string; port: number; pbk: string; sid: string; sni: string; wg?: WgServer }

/** Another server of the same set, as a profile lists it. */
export interface OtherServer { label: string; link: LinkServer; protocols: string[] }

export const OWN_LINK: LinkServer = {
  ip: serverConfig.serverIp,
  domain: serverConfig.serverDomain,
  port: serverConfig.serverPort,
  pbk: serverConfig.vlessPbk,
  sid: serverConfig.vlessSid,
  sni: serverConfig.vlessSni,
};

const IPV4_RE = /^\d{1,3}(\.\d{1,3}){3}$/;
const HOST_RE = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/i;
const PBK_RE = /^[A-Za-z0-9_-]{40,48}=?$/;
const SID_RE = /^[0-9a-f]{0,16}$/i;
const PROTOCOL_RE = /^[a-z0-9-]{2,24}$/;
const LABEL_RE = /^[\p{L}\p{N} ._-]{1,40}$/u;

/**
 * Link values received from another server. They end up inside links and
 * configuration files handed to client apps, so every field is checked
 * against the few characters it may hold; a field that fails is left empty.
 */
export function parseLinkServer(input: unknown): LinkServer | undefined {
  const s = input as Partial<Record<keyof LinkServer, unknown>> | null;
  if (!s || typeof s !== 'object') return undefined;
  const text = (v: unknown, re: RegExp) => (typeof v === 'string' && re.test(v) ? v : '');
  const port = typeof s.port === 'number' && Number.isInteger(s.port) && s.port > 0 && s.port < 65536 ? s.port : 443;
  const link: LinkServer = {
    ip: text(s.ip, IPV4_RE), domain: text(s.domain, HOST_RE).toLowerCase(), port,
    pbk: text(s.pbk, PBK_RE), sid: text(s.sid, SID_RE), sni: text(s.sni, HOST_RE).toLowerCase(),
  };
  const wg = parseWgServer(s.wg);
  if (wg) link.wg = wg;
  return link.ip || link.domain ? link : undefined;
}

/** The other servers in a sync request; anything malformed is left out. */
export function parseOtherServers(input: unknown): OtherServer[] {
  if (!Array.isArray(input)) return [];
  const out: OtherServer[] = [];
  for (const item of input.slice(0, 50)) {
    const o = item as { label?: unknown; link?: unknown; protocols?: unknown } | null;
    const link = parseLinkServer(o?.link);
    if (!o || !link || typeof o.label !== 'string' || !LABEL_RE.test(o.label) || !Array.isArray(o.protocols)) continue;
    const protocols = o.protocols.filter((p): p is string => typeof p === 'string' && PROTOCOL_RE.test(p)).slice(0, 40);
    out.push({ label: o.label, link, protocols });
  }
  return out;
}

// Routes that go through the server's name (the CDN routes, and the ones whose
// certificate is checked against the name).
const BY_NAME = new Set([
  'vmess-ws-tls', 'vmess-grpc-tls', 'vless-ws-tls', 'vless-grpc-tls', 'trojan-ws-tls',
  'vless-xhttp-tls', 'vmess-xhttp-tls', 'vless-httpupgrade', 'vmess-httpupgrade',
]);

/** Whether a link for this protocol can be written for that server at all. */
export function linkable(protocol: string, s: LinkServer): boolean {
  if (BY_NAME.has(protocol)) return s.domain !== '';
  if (protocol === 'trojan-tls') return s.ip !== '' && s.domain !== '';
  if (protocol === 'vless-reality') return s.ip !== '' && s.pbk !== '' && s.sni !== '';
  return s.ip !== '';
}
