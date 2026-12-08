import fs from 'fs';
import { readStateJson, writeStateJson } from './state-storage';
import { stableProtocols } from './sub-formats';

// One route per key, chosen by the server.
//
// Client apps choose between the entries of a profile by their own rules (the
// most common one spreads connections over all of them), and they ignore any
// rule a profile carries. A profile with a single entry leaves nothing to
// choose. So for a key in "one-route" mode (see profileMode) the profile holds one
// route, and this module decides which: it keeps the route while the key's
// traffic arrives on it and moves to the next one when the app keeps asking
// for the profile and no traffic arrives. The app asks by itself (see the
// update interval the profile route sends), so the user does nothing.
//
// The choice is kept per network: a route can work on mobile data and not on
// a Wi-Fi network, so the network the profile request comes from (the first
// part of its address) selects which choice is answered and which traffic
// counts as evidence.

const PROFILE_MODES_FILE = 'profile_modes.json';
const PINS_FILE = 'route_pins.json';
const LOG_ACCESS = process.env.LOG_ACCESS ?? '/var/log/xray/access.log';
const LOG_TAIL_BYTES = 24_000_000;

// Profile requests closer together than this count as one: a user tapping
// "update" several times must not walk through every route.
export const MIN_GAP_MS = 30 * 60_000;
// Requests in a row without traffic before the route changes: one for a route
// that never carried traffic for this key, two for one that did (the user may
// simply not be using the VPN).
const MISSES_NEVER_WORKED = 1;
const MISSES_WORKED_BEFORE = 2;
// Routes a key can be given, with the Xray inbound each one arrives on.
// Hysteria2 is left out: its traffic is not in the Xray log, so the server
// cannot tell a working session from one that connected and stalled.
const INBOUND_OF: Record<string, string> = {
  'vless-reality': 'vless-reality',
  'vless-ws-tls': 'vless-ws-tls',
  'trojan-ws-tls': 'trojan-ws-tls',
  'vmess-ws-tls': 'vmess-ws',
  'trojan-tls': 'trojan-tls',
  'shadowsocks': 'shadowsocks',
};

export interface PinChange { at: string; from: string | null; to: string; reason: string }

export interface PinState {
  route: string;        // protocol key the profile offers
  assignedAt: string;   // when this route was given
  lastCheckAt: string;  // last profile request that was counted
  missed: number;       // counted requests in a row without traffic on the route
  workedAt?: string;    // last traffic seen on this route
  history?: PinChange[];
}

/** Everything the server remembers for one key: one choice per network. */
export interface KeyPins { nets: Record<string, PinState>; lastNet?: string }

const PRIVATE_RE = /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|f[cd])/i;

/**
 * The network an address belongs to, coarse on purpose: the first two numbers
 * of an IPv4 address, the first two groups of an IPv6 one. Null for no
 * address, a private one, or the server's own (a request that arrived through
 * the VPN itself).
 */
export function netOf(address: string, serverIp = ''): string | null {
  const ip = address.trim().replace(/^\[|\]$/g, '');
  if (!ip || ip === serverIp || PRIVATE_RE.test(ip)) return null;
  if (ip.includes(':')) return ip.split(':').slice(0, 2).join(':').toLowerCase();
  const parts = ip.split('.');
  return parts.length === 4 ? `${parts[0]}.${parts[1]}` : null;
}

/** Routes this key can rotate through, best first. */
export function pinRing(protocols: string[]): string[] {
  return stableProtocols(protocols).filter(p => p in INBOUND_OF);
}

export type ProfileMode = 'spread' | 'one-route';

/**
 * How a key's profile is built, from PROFILE_MODES_FILE ({ "<key>": "<mode>" }):
 * - "spread": every distinct route except Hysteria2 (see pinRing). The client
 *   app tests the routes itself, leaves out the ones that fail and moves at
 *   once when one stops answering. Hysteria2 is left out because it can pass
 *   that test and still carry nothing.
 * - "one-route": the single route this module chooses (see the top comment).
 * A key not listed gets the full profile.
 */
export function profileMode(email: string): ProfileMode | null {
  const mode = readStateJson<Record<string, unknown>>(PROFILE_MODES_FILE)?.[email];
  return mode === 'spread' || mode === 'one-route' ? mode : null;
}

/**
 * The decision, with no file or clock access so it can be tested.
 * `lastTrafficMs(route)` is when traffic for the key was last seen on that
 * route, or null.
 */
export function decidePin(
  ring: string[],
  state: PinState | null,
  lastTrafficMs: (route: string) => number | null,
  nowMs: number,
  preferred?: string,
): { state: PinState; changed: boolean } | null {
  if (ring.length === 0) return null;
  const now = new Date(nowMs).toISOString();

  if (!state || !ring.includes(state.route)) {
    // A network seen for the first time starts on the route that last worked
    // for this key elsewhere, when there is one.
    const first = preferred && ring.includes(preferred) ? preferred : ring[0];
    const history = [...(state?.history ?? []), {
      at: now, from: state?.route ?? null, to: first,
      reason: state ? 'route no longer offered for this key' : 'first assignment',
    }].slice(-20);
    return { state: { route: first, assignedAt: now, lastCheckAt: now, missed: 0, history }, changed: true };
  }

  const seen = lastTrafficMs(state.route);
  if (seen !== null && seen > Date.parse(state.lastCheckAt)) {
    return {
      state: { ...state, lastCheckAt: now, missed: 0, workedAt: new Date(seen).toISOString() },
      changed: false,
    };
  }

  if (nowMs - Date.parse(state.lastCheckAt) < MIN_GAP_MS) return { state, changed: false };

  const missed = state.missed + 1;
  const limit = state.workedAt ? MISSES_WORKED_BEFORE : MISSES_NEVER_WORKED;
  if (missed < limit || ring.length === 1) {
    return { state: { ...state, lastCheckAt: now, missed }, changed: false };
  }

  const next = ring[(ring.indexOf(state.route) + 1) % ring.length];
  const history = [...(state.history ?? []), {
    at: now, from: state.route, to: next,
    reason: `${missed} profile request${missed === 1 ? '' : 's'} with no traffic on ${state.route}`,
  }].slice(-20);
  return { state: { route: next, assignedAt: now, lastCheckAt: now, missed: 0, history }, changed: true };
}

/**
 * When each inbound last carried a connection for this key, from the end of
 * the Xray log: per network ("inbound|net"), and "inbound|*" for connections
 * that arrived through the server's own proxy and carry no user address.
 */
function lastSeen(email: string, serverIp: string): Map<string, number> {
  const out = new Map<string, number>();
  try {
    const fd = fs.openSync(LOG_ACCESS, 'r');
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - LOG_TAIL_BYTES);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    fs.closeSync(fd);
    const needle = `email: ${email}`;
    const re = /^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}:\d{2}:\d{2})\S* from (?:tcp:|udp:)?(\[[0-9a-fA-F:]+\]|[\d.]+):\d+ .*\[([\w.-]+) (?:->|>>) /;
    for (const line of buf.toString('utf8').split('\n')) {
      if (!line.endsWith(needle)) continue;
      const m = re.exec(line);
      if (!m) continue;
      const ts = Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}Z`);
      if (!Number.isFinite(ts)) continue;
      const source = m[5].replace(/^\[|\]$/g, '');
      if (source === serverIp) continue;   // the server's own self-test
      const key = `${m[6]}|${netOf(source, serverIp) ?? '*'}`;
      if (ts > (out.get(key) ?? 0)) out.set(key, ts);
    }
  } catch {
    // no log: no evidence
  }
  return out;
}

/**
 * The route this key's profile offers now, for the network the request came
 * from. Called on each profile request.
 */
export function currentPin(
  email: string,
  protocols: string[],
  requester: string,
  serverIp = '',
  nowMs = Date.now(),
): PinState | null {
  const ring = pinRing(protocols);
  if (ring.length === 0) return null;

  const all = readStateJson<Record<string, KeyPins>>(PINS_FILE) ?? {};
  const mine: KeyPins = all[email] ?? { nets: {} };
  const known = Object.values(mine.nets).filter(p => ring.includes(p.route));

  // A request with no usable address (it came through the VPN itself, or the
  // address is missing) says nothing about a network: answer with the choice
  // of the network seen last and count nothing.
  const net = netOf(requester, serverIp);
  if (net === null) {
    const last = mine.lastNet ? mine.nets[mine.lastNet] : undefined;
    if (last && ring.includes(last.route)) return last;
    if (known.length > 0) return known[0];
  }
  const netKey = net ?? 'unknown';
  const prev = mine.nets[netKey] ?? null;

  const seen = lastSeen(email, serverIp);
  // Traffic counts for this network unless it clearly belongs to another one
  // this key is known on. A phone often asks for its profile from one address
  // and carries its traffic from another (IPv6 and IPv4, carrier address
  // pools), so an address that matches no known network counts too.
  const lastTrafficMs = (route: string): number | null => {
    const prefix = `${INBOUND_OF[route]}|`;
    let best = 0;
    for (const [key, ts] of seen) {
      if (!key.startsWith(prefix)) continue;
      const src = key.slice(prefix.length);
      if (src !== netKey && src !== '*' && src in mine.nets) continue;
      if (ts > best) best = ts;
    }
    return best > 0 ? best : null;
  };
  const preferred = known
    .filter(p => p.workedAt)
    .sort((a, b) => (a.workedAt! < b.workedAt! ? 1 : -1))[0]?.route;

  const decided = decidePin(ring, prev, lastTrafficMs, nowMs, preferred);
  if (!decided) return null;
  if (decided.state !== prev || mine.lastNet !== netKey) {
    try {
      writeStateJson(PINS_FILE, {
        ...all,
        [email]: { nets: { ...mine.nets, [netKey]: decided.state }, lastNet: netKey },
      });
    } catch {
      // state not writable: serve the decision anyway
    }
  }
  return decided.state;
}
