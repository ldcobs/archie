import fs from 'fs';

// What the host firewall dropped, read from its log.
//
// UFW writes one "[UFW BLOCK]" line per dropped connection attempt, but only a
// sample: its default logging is rate-limited, so the counts here are a lower
// bound. Nothing in this file changes the firewall; it only reads the log.

const LOG_UFW = process.env.LOG_UFW ?? '/var/log/host/ufw.log';
const TAIL_BYTES = 12_000_000;
const WINDOW_MS = 24 * 3600_000;
// Several routes ask for this on every poll; the log is read at most this often.
const READ_EVERY_MS = 15_000;

export interface FirewallActivity {
  available: boolean;                                  // false when no firewall log can be read
  dropped24h: number;                                  // logged drops in the last 24 hours
  sources24h: number;                                  // distinct source addresses among them
  hourly: number[];                                    // 24 values, oldest hour first
  ports: { port: number; proto: string; n: number }[]; // most targeted, most first
  sources: { ip: string; n: number }[];                // most active, most first
}

function tail(path: string): string[] {
  try {
    const fd = fs.openSync(path, 'r');
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - TAIL_BYTES);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    fs.closeSync(fd);
    return buf.toString('utf8').split('\n');
  } catch {
    return [];
  }
}

const PRIVATE_RE = /^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.|22[4-9]\.|23\d\.|f[cde]|::1$)/i;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Timestamp of a syslog line: ISO form, or the older "Dec  8 00:21:01" form (server time taken as UTC). */
export function lineTimeMs(line: string, nowMs: number): number | null {
  const iso = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)/.exec(line);
  if (iso) {
    const ms = Date.parse(iso[1]);
    return Number.isFinite(ms) ? ms : null;
  }
  const old = /^(\w{3})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})/.exec(line);
  if (!old) return null;
  const month = MONTHS.indexOf(old[1]);
  if (month < 0) return null;
  const year = new Date(nowMs).getUTCFullYear();
  let ms = Date.UTC(year, month, +old[2], +old[3], +old[4], +old[5]);
  if (ms > nowMs + 86400_000) ms = Date.UTC(year - 1, month, +old[2], +old[3], +old[4], +old[5]);
  return ms;
}

interface Drop { age: number; ts: number; src: string; proto?: string; port?: string }

/** One dropped attempt from outside within the window, or null for any other line. */
function dropOf(line: string, nowMs: number, windowMs: number, serverIp: string): Drop | null {
  if (!line.includes('[UFW BLOCK]')) return null;
  const ts = lineTimeMs(line, nowMs);
  if (ts === null) return null;
  const age = nowMs - ts;
  if (age < 0 || age >= windowMs) return null;
  // Only attempts coming in from outside: the server's own and private
  // addresses (containers, local broadcasts) are not attacks.
  if (!/ IN=\S+/.test(line)) return null;
  const src = / SRC=(\S+)/.exec(line)?.[1];
  if (!src || src === serverIp || PRIVATE_RE.test(src)) return null;
  return {
    age, ts, src,
    proto: / PROTO=(\w+)/.exec(line)?.[1]?.toLowerCase(),
    port: / DPT=(\d+)/.exec(line)?.[1],
  };
}

/** Summary of the given log lines; no file access, so it can be tested. */
export function summariseFirewallLog(lines: string[], nowMs: number, serverIp = ''): Omit<FirewallActivity, 'available'> {
  const hourly = new Array<number>(24).fill(0);
  const bySource = new Map<string, number>();
  const byPort = new Map<string, number>();
  let dropped = 0;

  for (const line of lines) {
    const d = dropOf(line, nowMs, WINDOW_MS, serverIp);
    if (!d) continue;
    dropped++;
    hourly[23 - Math.floor(d.age / 3600_000)]++;
    bySource.set(d.src, (bySource.get(d.src) ?? 0) + 1);
    if (d.proto && d.port) byPort.set(`${d.proto}:${d.port}`, (byPort.get(`${d.proto}:${d.port}`) ?? 0) + 1);
  }

  const top = <T,>(m: Map<string, number>, make: (key: string, n: number) => T, limit: number): T[] =>
    [...m.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, limit).map(([k, n]) => make(k, n));

  return {
    dropped24h: dropped,
    sources24h: bySource.size,
    hourly,
    ports: top(byPort, (k, n) => ({ proto: k.split(':')[0], port: Number(k.split(':')[1]), n }), 8),
    sources: top(bySource, (ip, n) => ({ ip, n }), 8),
  };
}

/** One address the firewall turned away. */
export interface FirewallSource {
  ip: string;
  count: number;       // logged drops in the window
  lastSeenMs: number;
  ports: string[];     // most tried first, as "tcp/23"
}

/** Addresses dropped within the window, most attempts first; no file access, so it can be tested. */
export function firewallSourcesFrom(lines: string[], nowMs: number, windowMs: number, serverIp = ''): FirewallSource[] {
  const by = new Map<string, { count: number; last: number; ports: Map<string, number> }>();
  for (const line of lines) {
    const d = dropOf(line, nowMs, windowMs, serverIp);
    if (!d) continue;
    const s = by.get(d.src) ?? { count: 0, last: 0, ports: new Map<string, number>() };
    s.count++;
    if (d.ts > s.last) s.last = d.ts;
    if (d.proto && d.port) s.ports.set(`${d.proto}/${d.port}`, (s.ports.get(`${d.proto}/${d.port}`) ?? 0) + 1);
    by.set(d.src, s);
  }
  return [...by.entries()]
    .map(([ip, s]) => ({
      ip,
      count: s.count,
      lastSeenMs: s.last,
      ports: [...s.ports.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 5).map(([k]) => k),
    }))
    .sort((a, b) => b.count - a.count || b.lastSeenMs - a.lastSeenMs || (a.ip < b.ip ? -1 : 1));
}

let read: { at: number; lines: string[]; available: boolean } | null = null;

function logLines(nowMs: number): { lines: string[]; available: boolean } {
  if (read && Math.abs(nowMs - read.at) < READ_EVERY_MS) return read;
  const current = tail(LOG_UFW);
  const rotated = tail(`${LOG_UFW}.1`);
  read = {
    at: nowMs,
    lines: rotated.concat(current),
    available: current.length > 0 || rotated.length > 0 || fs.existsSync(LOG_UFW),
  };
  return read;
}

export function getFirewallActivity(serverIp = '', nowMs = Date.now()): FirewallActivity {
  const { lines, available } = logLines(nowMs);
  return { available, ...summariseFirewallLog(lines, nowMs, serverIp) };
}

export function getFirewallSources(windowSeconds: number, serverIp = '', nowMs = Date.now()): FirewallSource[] {
  return firewallSourcesFrom(logLines(nowMs).lines, nowMs, windowSeconds * 1000, serverIp);
}
