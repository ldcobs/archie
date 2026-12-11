// ── WireGuard clients of this server ─────────────────────────────────────────
// WireGuard is kept by a service on the host. This server's API can read and
// change it; the dashboard asks the API for the server's public key, port and
// clients (to write a client's configuration, and to send the clients to the
// nodes), and on a node hands the main's clients to the API (lib/nodes.ts).

const VPN_API_URL   = process.env.VPN_API_URL          ?? 'http://vpn-api-v3:5900';
const VPN_API_TOKEN = process.env.VPN_API_V3_TOKEN     ?? '';
const VPN_API_BASE  = process.env.VPN_API_INTERNAL_URL ?? VPN_API_URL;

export interface WgClient { name: string; private: string; public: string; psk: string; ip: string }
/** address: this server's own WireGuard address with its network, e.g. 10.7.0.1/24. */
export interface WgState { publicKey: string; port: number; address: string; clients: WgClient[] }
/** What another server needs to write a client's configuration for this one. Not secret. */
export interface WgServer { pub: string; port: number; net: string }

const KEY_RE = /^[A-Za-z0-9+/]{43}=$/;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
const IP_RE = /^\d{1,3}(\.\d{1,3}){3}$/;
const NET_RE = /^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$/;
const FRESH_MS = 60_000;

let state: WgState | null = null;
let readAt = 0;
let reading: Promise<WgState | null> | null = null;

function headers(): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' };
  if (VPN_API_TOKEN) h.Authorization = `Bearer ${VPN_API_TOKEN}`;
  return h;
}

/** A client list as it may be used; anything malformed is left out. */
export function parseWgClients(input: unknown): WgClient[] {
  if (!Array.isArray(input)) return [];
  const out: WgClient[] = [];
  for (const item of input.slice(0, 500)) {
    const c = item as Partial<WgClient> | null;
    if (!c || typeof c.name !== 'string' || !NAME_RE.test(c.name)) continue;
    if (typeof c.public !== 'string' || !KEY_RE.test(c.public) || typeof c.private !== 'string' || !KEY_RE.test(c.private)) continue;
    if (typeof c.ip !== 'string' || !IP_RE.test(c.ip)) continue;
    const psk = typeof c.psk === 'string' && KEY_RE.test(c.psk) ? c.psk : '';
    out.push({ name: c.name, private: c.private, public: c.public, psk, ip: c.ip });
  }
  return out;
}

/** Ask the API now. Null when the API does not answer or the server has no WireGuard. */
export function readWg(): Promise<WgState | null> {
  if (reading) return reading;
  reading = (async () => {
    try {
      const res = await fetch(`${VPN_API_BASE}/vpn-api/wireguard/clients`, { headers: headers(), signal: AbortSignal.timeout(5000), cache: 'no-store' });
      const body = res.ok ? await res.json().catch(() => null) as { ok?: boolean; publicKey?: unknown; port?: unknown; address?: unknown; clients?: unknown } | null : null;
      const own = parseWgServer({ pub: body?.publicKey, port: body?.port, net: body?.address });
      state = body?.ok && own ? { publicKey: own.pub, port: own.port, address: own.net, clients: parseWgClients(body.clients) } : null;
    } catch {
      state = null;
    }
    readAt = Date.now();
    reading = null;
    return state;
  })();
  return reading;
}

/** The last answer, without waiting; asks again in the background when it is old. */
export function wgCached(): WgState | null {
  if (Date.now() - readAt > FRESH_MS) void readWg();
  return state;
}

/** The last answer if it is recent, otherwise a new one. */
export async function wgNow(): Promise<WgState | null> {
  return Date.now() - readAt > FRESH_MS ? readWg() : state;
}

/** WireGuard values of a server, as received; undefined when any of them is malformed. */
export function parseWgServer(input: unknown): WgServer | undefined {
  const w = input as Partial<Record<keyof WgServer, unknown>> | null;
  if (!w || typeof w.pub !== 'string' || !KEY_RE.test(w.pub) || typeof w.net !== 'string' || !NET_RE.test(w.net)) return undefined;
  const bits = Number(w.net.split('/')[1]);
  if (bits < 8 || bits > 30 || w.net.split('/')[0].split('.').some(p => Number(p) > 255)) return undefined;
  const port = typeof w.port === 'number' && Number.isInteger(w.port) && w.port > 0 && w.port < 65536 ? w.port : 51820;
  return { pub: w.pub, port, net: w.net };
}

/** This server's WireGuard values for the other servers, from the last answer. */
export function ownWgServer(): WgServer | undefined {
  return state ? { pub: state.publicKey, port: state.port, net: state.address } : undefined;
}

const toInt = (ip: string) => ip.split('.').reduce((n, p) => n * 256 + Number(p), 0);
const toIp = (n: number) => [n / 16777216, (n / 65536) % 256, (n / 256) % 256, n % 256].map(Math.floor).join('.');

/**
 * The address a client has on a server whose own address and network is `net`:
 * the same place in that server's network as in the one it was made in. Each
 * server keeps its own WireGuard network, so a client's address differs from
 * server to server while its keys stay the same. Null when that place is the
 * network's first or last address or the server's own.
 */
export function addressOn(ip: string, net: string): string | null {
  const [own, bits] = net.split('/');
  const size = 2 ** (32 - Number(bits));
  const base = toInt(own) - (toInt(own) % size);
  const host = toInt(ip) % size;
  if (host === 0 || host === size - 1 || base + host === toInt(own)) return null;
  return toIp(base + host);
}

/** The clients as one server carries them; a client without a free place there is left out. */
export function clientsOn(clients: WgClient[], net: string): WgClient[] {
  const out: WgClient[] = [];
  const taken = new Set<string>();
  for (const c of clients) {
    const ip = addressOn(c.ip, net);
    if (!ip || taken.has(ip)) continue;
    taken.add(ip);
    out.push({ ...c, ip });
  }
  return out;
}

/** Node side: make this server carry exactly these clients, each at its place in this server's network. */
export async function wgSync(clients: WgClient[]): Promise<{ ok: boolean; applied: number; error?: string }> {
  try {
    const own = await readWg();
    if (!own) return { ok: false, applied: 0, error: 'WireGuard is not set up on this server' };
    const res = await fetch(`${VPN_API_BASE}/vpn-api/wireguard/sync`, {
      method: 'POST', headers: headers(), body: JSON.stringify({ clients: clientsOn(clients, own.address) }), signal: AbortSignal.timeout(15_000), cache: 'no-store',
    });
    const body = await res.json().catch(() => null) as { ok?: boolean; applied?: number; error?: string; errors?: string[] } | null;
    readAt = 0;   // the next reader sees the new list
    if (res.ok && body?.ok) return { ok: true, applied: body.applied ?? clients.length };
    return { ok: false, applied: body?.applied ?? 0, error: String(body?.error ?? body?.errors?.join('; ') ?? `answered ${res.status}`).slice(0, 200) };
  } catch (e) {
    return { ok: false, applied: 0, error: String(e).slice(0, 200) };
  }
}

/** The configuration file a WireGuard app imports, for one client on one server; null when it has no place there. */
export function wgConfText(c: WgClient, serverIp: string, wg: WgServer): string | null {
  const ip = addressOn(c.ip, wg.net);
  if (!ip || !serverIp) return null;
  return [
    '[Interface]',
    `PrivateKey = ${c.private}`,
    `Address = ${ip}/${wg.net.split('/')[1]}`,
    'DNS = 1.1.1.1, 8.8.8.8',
    '',
    '[Peer]',
    `PublicKey = ${wg.pub}`,
    ...(c.psk ? [`PresharedKey = ${c.psk}`] : []),
    `Endpoint = ${serverIp}:${wg.port}`,
    'AllowedIPs = 0.0.0.0/0, ::/0',
    'PersistentKeepalive = 25',
  ].join('\n');
}
