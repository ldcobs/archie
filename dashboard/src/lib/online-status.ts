import { readStateJson } from './state-storage';
import { hysteriaOnlineUsers } from './hysteria-online';

// One rule for "is this user online", shared by the full stats and the fast
// status poll so the two can never disagree. A user is online when ANY of:
//   - Xray moved bytes for them in the last TRAFFIC_WINDOW (host poller, every 15 s)
//   - Xray logged a new connection for them in the last LOG_WINDOW
//   - they hold an open Hysteria2 session (host poller)
// A live socket alone is not counted: it outlives an ungraceful disconnect.
// There is no in-between state: anything else is offline.
const LIVE_FILE = 'traffic_live.json';
const REPORT_MAX_AGE_MS = 90_000;
const TRAFFIC_WINDOW_MS = 60_000;
const LOG_WINDOW_MS = 45_000;

interface TrafficLive { updated_at?: string; users?: Record<string, { last_active?: string }> }

export interface OnlineSignals {
  hysteria: Map<string, number>;
  trafficAt: Map<string, number>;
}

export function loadOnlineSignals(nowMs = Date.now()): OnlineSignals {
  const trafficAt = new Map<string, number>();
  const live = readStateJson<TrafficLive>(LIVE_FILE) ?? {};
  const reported = Date.parse(live.updated_at ?? '');
  // A stale report means the host poller stopped; do not trust it either way.
  if (Number.isFinite(reported) && nowMs - reported <= REPORT_MAX_AGE_MS) {
    for (const [email, item] of Object.entries(live.users ?? {})) {
      const at = Date.parse(item?.last_active ?? '');
      if (Number.isFinite(at)) trafficAt.set(email, at);
    }
  }
  return { hysteria: hysteriaOnlineUsers(nowMs), trafficAt };
}

const INBOUND_LABEL: Record<string, string> = {
  'vless-reality': 'VLESS Reality',
  'vmess-ws': 'VMess WS',
  'vmess-grpc': 'VMess gRPC',
  'vless-ws-tls': 'VLESS WS',
  'vless-grpc-tls': 'VLESS gRPC',
  'trojan-ws-tls': 'Trojan WS',
  'trojan-tls': 'Trojan TLS',
  'shadowsocks': 'Shadowsocks',
};

export const INBOUND_TAG_RE = /\[([\w.-]+) (?:->|>>) /;

export function resolveOnline(
  email: string,
  lastLogMs: number | null,
  lastInboundTag: string | null,
  signals: OnlineSignals,
  nowMs = Date.now(),
): { online: boolean; via: string | null } {
  const logAge = lastLogMs === null ? Infinity : nowMs - lastLogMs;
  const trafficAt = signals.trafficAt.get(email);
  const trafficAge = trafficAt === undefined ? Infinity : nowMs - trafficAt;
  const hysteriaSince = signals.hysteria.get(email.split('@')[0]);
  const onHysteria = hysteriaSince !== undefined;
  const onXray = trafficAge <= TRAFFIC_WINDOW_MS || logAge <= LOG_WINDOW_MS;
  if (!onXray && !onHysteria) return { online: false, via: null };
  // The protocol is the one that opened a connection most recently: the open
  // Hysteria session if it started after the last Xray connection, else the
  // inbound of that connection.
  const xrayLabel = lastInboundTag ? (INBOUND_LABEL[lastInboundTag] ?? lastInboundTag) : null;
  const hysteriaNewer = onHysteria && (lastLogMs === null || (hysteriaSince as number) >= lastLogMs);
  const via = (!onXray || hysteriaNewer || !xrayLabel) && onHysteria ? 'Hysteria2' : xrayLabel;
  return { online: true, via };
}
