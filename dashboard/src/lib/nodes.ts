import crypto from 'crypto';
import fs from 'fs';
import { readStateJson, resolveStateFilePath, writeStateJson } from './state-storage';
import { alertOwner, setXrayUserLive } from './owner-alert';
import type { UserMeta } from './types';
import { PRODUCT_VERSION } from './product-version';
import { OWN_LINK, parseLinkServer, type LinkServer, type OtherServer } from './link-server';
import { ownWgServer, wgNow, type WgClient } from './wireguard';
import { deleteMeta, loadMeta, upsertMeta } from './user-meta';
import {
  availableProtocolKeys, emailToUuid, removeUser, syncUserAcrossInbounds, userProtocolMembership,
} from './xray-config';

// Several servers, one set of keys.
//
// One server is the main: its dashboard is where keys are managed. The others
// are nodes: complete installs whose dashboard is not used by people. The main
// tells each node which keys it must carry, over a private link, and the node
// makes its own configuration match. The list is always the whole list, so a
// node that missed a change catches up on the next one.
//
// A server is a node only when NODE_ROLE_FILE exists; without it every node
// route answers "not found" and nothing here can change its keys.

const NODES_FILE = 'nodes.json';          // on the main: the nodes it drives
const NODE_ROLE_FILE = 'node_role.json';  // on a node: who may drive it
const NODE_SEEN_FILE = 'node_seen.json';  // on a node: the last key list it received
const TAKEOVER_FILE = 'nodes_takeover.json'; // on the main: the takeover password, hashed
const PROMOTED_FILE = 'nodes_promoted.json'; // on a node that took over: whom it took over from
const REPLACED_FILE = 'nodes_replaced.json'; // on a main that was taken over from: by whom

/** One key as the main wants it on a node. No protocols = no access. */
export interface NodeKey { email: string; uuid: string; protocols: string[] }

export interface NodeRecord {
  id: string;            // short, stable, chosen by the main
  label: string;         // shown to the owner and in route names
  address: string;       // where the main reaches the node's dashboard, e.g. "10.8.0.20:3000"
  token: string;         // sent as a bearer token; the node keeps only its hash
  enabled: boolean;
  addedAt: string;
  lastSyncAt?: string;
  lastOk?: boolean;
  lastError?: string;
  protocols?: string[];  // what the node offers, as it last reported
  publicIp?: string;     // the node's own public address, as it last reported (for its country)
  blocked?: boolean;     // the owner took this node out of service: it is sent an empty key list
  report?: NodeReport;   // the node's own numbers, as it last reported
  usageBase?: Record<string, { month: string; bytes: number }>;   // usage not counted after a reset on the main
  link?: LinkServer;     // how clients reach the node, as it last reported (for the shared profile)
  version?: string;      // the product version the node runs, as it last reported
  lastOkAt?: string;     // the last send the node accepted
  wg?: NodeWg;           // how the node took the WireGuard clients, as it last reported
}

/** How a node took the WireGuard clients it was sent. */
export interface NodeWg { ok: boolean; applied: number; error?: string }

/** What a node says about itself each time it is sent the key list. */
export interface NodeReport {
  keys: number; online: number; rxMbps: number | null; txMbps: number | null; at: string;
  month?: string;                    // YYYY-MM the usage below belongs to
  usage?: Record<string, number>;    // bytes used on that server this month, by key name
}

/** The takeover password as servers keep it: never the password itself. */
export interface Takeover { salt: string; hash: string }

export interface NodeRole { tokenHash: string; joinedAt: string; takeover?: Takeover }

/** Another node of the same main, as a node knows it (for a takeover). */
export interface NodePeer { label: string; address: string }

const EMAIL_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}[a-zA-Z0-9]$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function newToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

/** True when `presented` is the token whose hash the node holds. */
export function tokenMatches(presented: string, tokenHash: string): boolean {
  const a = Buffer.from(hashToken(presented), 'hex');
  const b = Buffer.from(tokenHash, 'hex');
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}

export function nodeRole(): NodeRole | null {
  const role = readStateJson<NodeRole>(NODE_ROLE_FILE);
  return role && typeof role.tokenHash === 'string' && role.tokenHash.length === 64 ? role : null;
}

/** What a node remembers of the last key list it accepted (shown on its Multi-Server page). */
export interface NodeSeen {
  lastSyncAt: string; main: string; keys: number;
  mainIp?: string; label?: string; number?: number;
  blocked?: boolean;      // the main took this node out of service
  peers?: NodePeer[];     // the main's other nodes, needed if this one takes over
  servers?: OtherServer[]; // the other servers that carry the same keys, for the shared profile
  mainVersion?: string;   // the product version the main runs
}

const IPV4_RE = /^\d{1,3}(\.\d{1,3}){3}$/;
const VERSION_RE = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;

export { PRODUCT_VERSION };
const LABEL_RE = /^[\p{L}\p{N} ._-]{1,40}$/u;
const ADDRESS_RE = /^(?:https?:\/\/)?(?:\d{1,3}(?:\.\d{1,3}){3}|[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?)(?::\d{2,5})?$/i;

/**
 * Where another server's dashboard is reached. An address that starts with
 * https:// is used as written (a server reached by its name, over the
 * internet); a bare address is a private link and is reached over http.
 */
function nodeUrl(address: string, route: string): string {
  return `${/^https?:\/\//i.test(address) ? address : `http://${address}`}${BASE_PATH}${route}`;
}

/** The other nodes in a sync request; anything malformed is left out. */
export function parsePeers(input: unknown): NodePeer[] {
  if (!Array.isArray(input)) return [];
  const peers: NodePeer[] = [];
  for (const item of input.slice(0, 50)) {
    const p = item as Partial<NodePeer> | null;
    if (p && typeof p.label === 'string' && typeof p.address === 'string' && LABEL_RE.test(p.label) && ADDRESS_RE.test(p.address)) {
      peers.push({ label: p.label, address: p.address.toLowerCase() });
    }
  }
  return peers;
}

export function recordSeen(seen: { main: string; keys: number; mainIp?: string; label?: string; number?: number; blocked?: boolean; peers?: NodePeer[]; servers?: OtherServer[]; mainVersion?: string }): void {
  const number = seen.number ?? 0;
  if (readStateJson<{ at: string }>(ALERT_FILE)) {
    // The owner was told the main had gone quiet: say that it is back.
    dropState(ALERT_FILE);
    void alertOwner(`Node ${seen.label ?? ''} (${process.env.NEXT_PUBLIC_SERVER_IP ?? ''}): the main server ${seen.mainIp ?? seen.main} is heard again.`);
  }
  try {
    writeStateJson(NODE_SEEN_FILE, {
      lastSyncAt: new Date().toISOString(), main: seen.main.slice(0, 120), keys: seen.keys,
      mainIp: IPV4_RE.test(seen.mainIp ?? '') ? seen.mainIp : undefined,
      label: LABEL_RE.test(seen.label ?? '') ? seen.label : undefined,
      number: Number.isInteger(number) && number > 0 && number < 1000 ? number : undefined,
      blocked: seen.blocked === true ? true : undefined,
      peers: seen.peers ?? [],
      servers: seen.servers ?? [],
      mainVersion: VERSION_RE.test(seen.mainVersion ?? '') ? seen.mainVersion : undefined,
    } satisfies NodeSeen);
  } catch { /* shown as "not seen yet" */ }
}

export function nodeSeen(): NodeSeen | null {
  const seen = readStateJson<NodeSeen>(NODE_SEEN_FILE);
  return seen && typeof seen.lastSyncAt === 'string' ? seen : null;
}

/**
 * node: joined to a main. main: drives at least one node. single: neither.
 * replaced: was the main until a node took over; it sends nothing and its keys
 * are locked until the owner takes back or joins it to the new main.
 */
export type ServerRole = 'main' | 'node' | 'single' | 'replaced';

export function serverRole(): ServerRole {
  if (nodeRole()) return 'node';
  if (replacedInfo()) return 'replaced';
  return listNodes().length > 0 ? 'main' : 'single';
}

/** On a node that took over: the token its former main still uses, and when it happened. */
export interface PromotedInfo { formerTokenHash: string; formerMain: string; at: string }
/** On a main that was taken over from: who took over, and when. */
export interface ReplacedInfo { by: string; label: string; at: string }

export function promotedInfo(): PromotedInfo | null {
  const p = readStateJson<PromotedInfo>(PROMOTED_FILE);
  return p && typeof p.formerTokenHash === 'string' && p.formerTokenHash.length === 64 ? p : null;
}

export function replacedInfo(): ReplacedInfo | null {
  const r = readStateJson<ReplacedInfo>(REPLACED_FILE);
  return r && typeof r.at === 'string' ? r : null;
}

function dropState(...names: string[]): void {
  for (const name of names) {
    try { fs.unlinkSync(resolveStateFilePath(name)); } catch { /* already gone */ }
  }
}

/**
 * On a server that took over: is the caller its former main, still sending
 * with the old token? Then it is told so, instead of "not found", and can show
 * its owner that it was replaced.
 */
export function tookOverFrom(presented: string): { by: string; at: string } | null {
  const p = promotedInfo();
  if (!p || !presented || !tokenMatches(presented, p.formerTokenHash)) return null;
  return { by: process.env.NEXT_PUBLIC_DOMAIN || process.env.NEXT_PUBLIC_SERVER_IP || '', at: p.at };
}

/** The keys in a sync request, or a reason they cannot be used. */
export function parseNodeKeys(input: unknown): { keys: NodeKey[] } | { error: string } {
  if (!Array.isArray(input)) return { error: 'keys must be a list' };
  const keys: NodeKey[] = [];
  const seen = new Set<string>();
  for (const item of input) {
    const k = item as Partial<NodeKey> | null;
    if (!k || typeof k.email !== 'string' || typeof k.uuid !== 'string' || !Array.isArray(k.protocols)) {
      return { error: 'each key needs email, uuid and protocols' };
    }
    if (!EMAIL_RE.test(k.email)) return { error: `key name not accepted: ${k.email.slice(0, 64)}` };
    if (!UUID_RE.test(k.uuid)) return { error: `key id not accepted for ${k.email}` };
    if (!k.protocols.every(p => typeof p === 'string' && /^[a-z0-9-]{1,40}$/.test(p))) {
      return { error: `protocol list not accepted for ${k.email}` };
    }
    if (seen.has(k.email)) return { error: `key listed twice: ${k.email}` };
    seen.add(k.email);
    keys.push({ email: k.email, uuid: k.uuid.toLowerCase(), protocols: [...new Set(k.protocols)] });
  }
  return { keys };
}

export interface KeySyncPlan {
  set: NodeKey[];     // keys to create or bring in line (id or protocols differ)
  remove: string[];   // key names to take off this server
}

/**
 * What a node has to change so that it carries exactly `desired`. A protocol
 * the node does not offer is left out; a key left with no protocol here is
 * removed. No file access, so it can be tested.
 */
export function planKeySync(
  current: Record<string, { uuid: string; protocols: string[] }>,
  desired: NodeKey[],
  available: string[],
): KeySyncPlan {
  const offered = new Set(available);
  const set: NodeKey[] = [];
  const keep = new Set<string>();
  for (const key of desired) {
    const protocols = key.protocols.filter(p => offered.has(p)).sort();
    if (protocols.length === 0) continue;
    keep.add(key.email);
    const now = current[key.email];
    const same = now
      && now.uuid.toLowerCase() === key.uuid
      && now.protocols.length === protocols.length
      && [...now.protocols].sort().every((p, i) => p === protocols[i]);
    if (!same) set.push({ email: key.email, uuid: key.uuid, protocols });
  }
  const remove = Object.keys(current).filter(email => !keep.has(email)).sort();
  return { set, remove };
}

export interface KeySyncResult { ok: boolean; set: number; removed: number; errors: string[]; protocols: string[] }

/** The key names a sync changed, for telling the running Xray. */
interface KeySyncChange { set: string[]; removed: string[] }

/**
 * Node side: make this server's keys match the list from the main.
 * An empty list would remove every key, so it has to be asked for by name.
 */
export function applyKeySync(desired: NodeKey[], allowEmpty = false, change?: KeySyncChange): KeySyncResult {
  const available = availableProtocolKeys();
  const membership = userProtocolMembership();
  const ids = emailToUuid();
  const current: Record<string, { uuid: string; protocols: string[] }> = {};
  for (const [email, uuid] of Object.entries(ids)) current[email] = { uuid, protocols: membership[email] ?? [] };

  if (desired.length === 0 && Object.keys(current).length > 0 && !allowEmpty) {
    return { ok: false, set: 0, removed: 0, errors: ['empty key list refused'], protocols: available };
  }

  const plan = planKeySync(current, desired, available);
  const errors: string[] = [];
  let set = 0;
  let removed = 0;
  for (const key of plan.set) {
    const r = syncUserAcrossInbounds(key.uuid, key.email, key.protocols, 'node-sync');
    if (r.ok) { set++; change?.set.push(key.email); } else errors.push(`${key.email}: ${r.error ?? 'not applied'}`);
  }
  for (const email of plan.remove) {
    const r = removeUser(email, 'node-sync');
    if (r.ok) { removed++; change?.removed.push(email); } else errors.push(`${email}: ${r.error ?? 'not removed'}`);
  }
  return { ok: errors.length === 0, set, removed, errors, protocols: available };
}

/**
 * The same, and then the running Xray is told: writing the configuration is
 * not enough, a key works only once the running service knows it. Each changed
 * key is taken out and put back (a changed id or protocol list would otherwise
 * stay as it was), each removed key is taken out. No restart, so nobody
 * connected through this server is dropped.
 */
export async function applyKeySyncLive(desired: NodeKey[], allowEmpty = false): Promise<KeySyncResult> {
  const change: KeySyncChange = { set: [], removed: [] };
  const result = applyKeySync(desired, allowEmpty, change);
  for (const email of change.removed) await setXrayUserLive(email, 'disable');
  for (const email of change.set) {
    await setXrayUserLive(email, 'disable');
    if (!(await setXrayUserLive(email, 'enable'))) result.errors.push(`${email}: saved, but the running service was not told`);
  }
  if (result.errors.length > 0) result.ok = false;
  return result;
}

// ---------------------------------------------------------- takeover password
//
// One password, set on the main, lets the owner turn a node into the main when
// the main is lost. The main keeps a salted hash and hands the same hash to
// every node, so each can check the password by itself with the main gone.

export const TAKEOVER_MIN_LENGTH = 12;

function takeoverHash(password: string, salt: string): string {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function validTakeover(t: unknown): t is Takeover {
  const v = t as Partial<Takeover> | null;
  return !!v && typeof v.salt === 'string' && /^[0-9a-f]{32}$/.test(v.salt) && typeof v.hash === 'string' && /^[0-9a-f]{128}$/.test(v.hash);
}

/** The hash this server holds: its own on a main, the main's on a node. */
export function heldTakeover(): Takeover | null {
  const role = nodeRole();
  const held = role ? role.takeover : readStateJson<Takeover>(TAKEOVER_FILE);
  return validTakeover(held) ? { salt: held.salt, hash: held.hash } : null;
}

export function setTakeoverPassword(password: string): { ok: true } | { error: string } {
  if (nodeRole()) return { error: 'This server is a node. Set the takeover password on the main server.' };
  password = password.trim();
  if (password.length < TAKEOVER_MIN_LENGTH) return { error: `Takeover password: at least ${TAKEOVER_MIN_LENGTH} characters` };
  const salt = crypto.randomBytes(16).toString('hex');
  writeStateJson(TAKEOVER_FILE, { salt, hash: takeoverHash(password, salt) } satisfies Takeover);
  return { ok: true };
}

export function takeoverMatches(password: string, held: Takeover | null = heldTakeover()): boolean {
  if (!held || typeof password !== 'string') return false;
  // Spaces or a line break picked up when the password was pasted do not count.
  password = password.trim();
  if (password.length === 0 || password.length > 256) return false;
  const a = Buffer.from(takeoverHash(password, held.salt), 'hex');
  const b = Buffer.from(held.hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Node side: keep the hash the main sent, so a takeover can be checked here. */
export function rememberTakeover(input: unknown): void {
  const role = nodeRole();
  if (!role || !validTakeover(input)) return;
  if (role.takeover?.salt === input.salt && role.takeover?.hash === input.hash) return;
  writeStateJson(NODE_ROLE_FILE, { ...role, takeover: { salt: input.salt, hash: input.hash } } satisfies NodeRole);
}

// ------------------------------------------------------------- key details
//
// Names, groups, limits and expiry live on the main. Nodes are sent a copy so
// their pages show the same names and so a node that takes over loses nothing.

type SyncedMeta = Pick<UserMeta, 'uuid' | 'displayName' | 'group'> & Partial<Pick<UserMeta,
  'isOwner' | 'notes' | 'expiresAt' | 'trafficLimitGB' | 'connectionLimit' | 'protocols' | 'disabled' | 'disabledReason'>>;

export function metaForNodes(): SyncedMeta[] {
  return Object.values(loadMeta()).map(m => ({
    uuid: m.uuid, displayName: m.displayName, group: m.group, isOwner: m.isOwner, notes: m.notes,
    expiresAt: m.expiresAt ?? null, trafficLimitGB: m.trafficLimitGB, connectionLimit: m.connectionLimit,
    protocols: m.protocols, disabled: m.disabled, disabledReason: m.disabledReason,
  }));
}

/** Node side: make the stored key details match the main's. Returns how many were written. */
export function applyMetaSync(input: unknown): number {
  if (!Array.isArray(input)) return 0;
  const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : undefined);
  const count = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
  const keep = new Set<string>();
  let written = 0;
  for (const item of input.slice(0, 5000)) {
    const m = item as Partial<SyncedMeta> | null;
    if (!m || typeof m.uuid !== 'string' || !UUID_RE.test(m.uuid)) continue;
    const uuid = m.uuid.toLowerCase();
    keep.add(uuid);
    const reason = m.disabledReason;
    upsertMeta(uuid, {
      displayName: text(m.displayName, 80) || uuid.slice(0, 8),
      group: text(m.group, 80) || 'Ungrouped',
      isOwner: m.isOwner === true,
      notes: text(m.notes, 2000),
      expiresAt: typeof m.expiresAt === 'string' ? m.expiresAt.slice(0, 40) : null,
      trafficLimitGB: count(m.trafficLimitGB) ?? 0,
      connectionLimit: count(m.connectionLimit) ?? 0,
      protocols: Array.isArray(m.protocols) ? m.protocols.filter(p => typeof p === 'string' && /^[a-z0-9-]{1,40}$/.test(p)) : undefined,
      disabled: m.disabled === true,
      disabledReason: reason === 'traffic_limit' || reason === 'expired' || reason === 'manual' ? reason : null,
    });
    written++;
  }
  for (const uuid of Object.keys(loadMeta())) if (!keep.has(uuid.toLowerCase())) deleteMeta(uuid);
  return written;
}

// ---------------------------------------------------------------- main side

export function listNodes(): NodeRecord[] {
  const nodes = readStateJson<NodeRecord[]>(NODES_FILE);
  return Array.isArray(nodes) ? nodes : [];
}

export function saveNodes(nodes: NodeRecord[]): void {
  writeStateJson(NODES_FILE, nodes);
}

/** Every key of this server as a node should carry it. */
export function desiredKeys(): NodeKey[] {
  const membership = userProtocolMembership();
  return Object.entries(emailToUuid())
    .map(([email, uuid]) => ({ email, uuid: uuid.toLowerCase(), protocols: [...(membership[email] ?? [])].sort() }))
    .filter(k => EMAIL_RE.test(k.email) && UUID_RE.test(k.uuid))
    .sort((a, b) => (a.email < b.email ? -1 : 1));
}

const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH ?? '/v3';
const SYNC_TIMEOUT_MS = 10_000;

/** What the main sends besides the keys; the same for every node. */
interface SyncContext {
  from: string; fromIp: string; takeover: Takeover | null; meta: SyncedMeta[]; peers: (NodePeer & { id: string })[];
  servers: (OtherServer & { id: string })[];   // every server a profile may list; id '' is this one
  wgClients?: WgClient[];                      // this server's WireGuard clients; not set when it has no WireGuard
}

function numberOr(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
}

function parseReport(input: unknown, at: string): NodeReport | undefined {
  const r = input as Partial<NodeReport> | null;
  if (!r || typeof r !== 'object') return undefined;
  const usage: Record<string, number> = {};
  if (r.usage && typeof r.usage === 'object') {
    for (const [name, bytes] of Object.entries(r.usage).slice(0, 5000)) {
      if (EMAIL_RE.test(name) && typeof bytes === 'number' && Number.isFinite(bytes) && bytes >= 0) usage[name] = bytes;
    }
  }
  return {
    keys: numberOr(r.keys) ?? 0, online: numberOr(r.online) ?? 0, rxMbps: numberOr(r.rxMbps), txMbps: numberOr(r.txMbps), at,
    month: typeof r.month === 'string' && /^\d{4}-\d{2}$/.test(r.month) ? r.month : undefined,
    usage,
  };
}

/**
 * What a key used on the nodes this month, as they last reported it. The main
 * adds this to its own count, so a traffic limit holds across servers.
 */
export function nodeUsageBytes(name: string, month: string): number {
  let total = 0;
  for (const n of listNodes()) {
    if (n.report?.month !== month) continue;
    const base = n.usageBase?.[name];
    total += Math.max(0, (n.report.usage?.[name] ?? 0) - (base && base.month === month ? base.bytes : 0));
  }
  return total;
}

/** A key's month was reset on the main: what the nodes reported so far no longer counts. */
export function resetNodeUsage(name: string, month: string): void {
  const nodes = listNodes();
  let changed = false;
  for (const n of nodes) {
    const used = n.report?.month === month ? n.report.usage?.[name] ?? 0 : 0;
    if (used > 0) { n.usageBase = { ...n.usageBase, [name]: { month, bytes: used } }; changed = true; }
  }
  if (changed) saveNodes(nodes);
}

// Set by a send that was answered "I took over"; read once by the run that made it.
let tookOver: ReplacedInfo | null = null;

/** This server's link values, with its WireGuard values when it has WireGuard. */
export function ownLink(): LinkServer {
  const wg = ownWgServer();
  return wg ? { ...OWN_LINK, wg } : OWN_LINK;
}

/**
 * The WireGuard clients a node should carry: all of this server's, except a
 * client whose key (the key named like it) has no access at the moment. A
 * node that is sent no keys is sent no clients.
 */
function wgClientsFor(keys: NodeKey[], clients: WgClient[]): WgClient[] {
  if (keys.length === 0) return [];
  const off = new Set(keys.filter(k => k.protocols.length === 0).map(k => k.email.split('@')[0]));
  return clients.filter(c => !off.has(c.name));
}

function parseNodeWg(input: unknown): NodeWg | undefined {
  const w = input as Partial<NodeWg> | null;
  if (!w || typeof w !== 'object' || typeof w.ok !== 'boolean') return undefined;
  return {
    ok: w.ok, applied: typeof w.applied === 'number' && w.applied >= 0 ? Math.floor(w.applied) : 0,
    error: typeof w.error === 'string' && w.error ? w.error.slice(0, 200) : undefined,
  };
}

/** Send the key list to one node and record how it went. A blocked node is sent an empty list. */
export async function syncNode(node: NodeRecord, keys: NodeKey[] = desiredKeys(), ctx: Partial<SyncContext> = {}, number = 0): Promise<NodeRecord> {
  const at = new Date().toISOString();
  const sent = node.blocked ? [] : keys;
  try {
    const res = await fetch(nodeUrl(node.address, '/api/node/sync'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${node.token}` },
      body: JSON.stringify({
        keys: sent, allowEmpty: sent.length === 0, blocked: node.blocked === true,
        from: ctx.from ?? '', fromIp: ctx.fromIp ?? '',
        // label and number: how the main lists this node, so the node can name itself.
        label: node.label, number,
        takeover: ctx.takeover ?? undefined,
        meta: ctx.meta ?? [],
        peers: (ctx.peers ?? []).filter(p => p.id !== node.id).map(p => ({ label: p.label, address: p.address })),
        // The other servers a profile answered by this node should list, and this server's version.
        servers: (ctx.servers ?? []).filter(x => x.id !== node.id).map(x => ({ label: x.label, link: x.link, protocols: x.protocols })),
        version: PRODUCT_VERSION,
        // The WireGuard clients the node should carry. Left out when this
        // server could not read its own: the node then keeps what it has.
        wgClients: ctx.wgClients === undefined ? undefined : wgClientsFor(sent, ctx.wgClients),
      }),
      signal: AbortSignal.timeout(SYNC_TIMEOUT_MS),
      cache: 'no-store',
    });
    const body = await res.json().catch(() => null) as (Partial<KeySyncResult> & { error?: string; publicIp?: unknown; report?: unknown; replaced?: unknown; by?: unknown; at?: unknown; link?: unknown; version?: unknown; wg?: unknown }) | null;
    if (body?.replaced === true) {
      // This node took over as main while this server was away.
      tookOver = { by: typeof body.by === 'string' && body.by ? body.by.slice(0, 120) : node.publicIp ?? node.address, label: node.label, at: typeof body.at === 'string' ? body.at.slice(0, 40) : at };
      return { ...node, lastSyncAt: at, lastOk: false, lastError: 'took over as main' };
    }
    if (!res.ok || !body?.ok) {
      const why = body?.error ?? body?.errors?.join('; ') ?? `answered ${res.status}`;
      return { ...node, lastSyncAt: at, lastOk: false, lastError: String(why).slice(0, 300) };
    }
    const publicIp = typeof body.publicIp === 'string' && IPV4_RE.test(body.publicIp) ? body.publicIp : node.publicIp;
    return {
      ...node, lastSyncAt: at, lastOk: true, lastOkAt: at, lastError: undefined,
      protocols: body.protocols ?? node.protocols, publicIp, report: parseReport(body.report, at) ?? node.report,
      link: parseLinkServer(body.link) ?? node.link,
      version: typeof body.version === 'string' && VERSION_RE.test(body.version) ? body.version : node.version,
      wg: parseNodeWg(body.wg),
    };
  } catch (e) {
    return { ...node, lastSyncAt: at, lastOk: false, lastError: String(e).slice(0, 300) };
  }
}

// ------------------------------------------------------------ shared profile
//
// A key's profile lists the routes of every server that carries the key, so a
// client app holds all of them and moves between servers by itself.

const MAIN_LABEL = 'Main';

/**
 * The protocols a key can use on this server: the ones its Xray configuration
 * offers, and Hysteria2 wherever Reality is offered. Hysteria2 keeps its own
 * user list, which a service on the host fills from the Reality keys
 * (scripts/apply-vpn-changes.sh), on a node exactly as on a main.
 */
export function offeredProtocols(): string[] {
  const available = availableProtocolKeys();
  return available.includes('vless-reality') ? [...available, 'hysteria2'] : available;
}
// A node the main could not reach for this long is left out of profiles.
const PROFILE_LEAVE_OUT_MS = 10 * 60_000;

function inProfile(n: NodeRecord, nowMs = Date.now()): boolean {
  if (!n.enabled || n.blocked || !n.link || !n.protocols?.length) return false;
  const okAt = Date.parse(n.lastOkAt ?? (n.lastOk ? n.lastSyncAt ?? '' : ''));
  return Number.isFinite(okAt) && nowMs - okAt < PROFILE_LEAVE_OUT_MS;
}

/**
 * The other servers a profile answered here should list. On a main: its nodes
 * that are in service and were reached lately. On a node: what the main said
 * with its last send (the main itself and the other nodes). A server that was
 * taken over from lists none: its keys are locked.
 */
export function otherServers(nowMs = Date.now()): OtherServer[] {
  if (nodeRole()) return nodeSeen()?.servers ?? [];
  if (replacedInfo()) return [];
  return listNodes().filter(n => inProfile(n, nowMs)).map(n => ({ label: n.label, link: n.link as LinkServer, protocols: n.protocols ?? [] }));
}

/** Send the key list to every enabled node. */
export async function syncAllNodes(): Promise<NodeRecord[]> {
  const nodes = listNodes();
  if (nodes.length === 0 || nodeRole() || replacedInfo()) return nodes;
  const keys = desiredKeys();
  tookOver = null;
  const wg = await wgNow();
  const ctx: SyncContext = {
    wgClients: wg?.clients,
    // How this server names itself to its nodes: its public name or address.
    from: process.env.NEXT_PUBLIC_DOMAIN || process.env.NEXT_PUBLIC_SERVER_IP || '',
    fromIp: process.env.NEXT_PUBLIC_SERVER_IP || '',
    takeover: heldTakeover(),
    meta: metaForNodes(),
    peers: nodes.map(n => ({ id: n.id, label: n.label, address: n.address })),
    servers: [
      { id: '', label: MAIN_LABEL, link: ownLink(), protocols: offeredProtocols() },
      ...nodes.filter(n => inProfile(n)).map(n => ({ id: n.id, label: n.label, link: n.link as LinkServer, protocols: n.protocols ?? [] })),
    ],
  };
  const done = await Promise.all(nodes.map((n, i) => (n.enabled ? syncNode(n, keys, ctx, i + 1) : Promise.resolve(n))));
  if (tookOver) { writeStateJson(REPLACED_FILE, tookOver satisfies ReplacedInfo); tookOver = null; }
  // A node added, removed or blocked while this ran keeps that change.
  const now = listNodes();
  saveNodes(now.map(n => {
    const d = done.find(x => x.id === n.id);
    return d ? { ...d, blocked: n.blocked, enabled: n.enabled, label: n.label, address: n.address, token: n.token } : n;
  }));
  return listNodes();
}

/** Take a node out of service, or put it back. The node is told on the next send. */
export function setNodeBlocked(id: string, blocked: boolean): boolean {
  const nodes = listNodes();
  if (!nodes.some(n => n.id === id)) return false;
  saveNodes(nodes.map(n => (n.id === id ? { ...n, blocked: blocked ? true : undefined } : n)));
  return true;
}

// ------------------------------------------------------------------ takeover
//
// A node becomes the main when the owner asks for it on that node and gives
// the takeover password. It then tells every other node, with the same
// password, to follow it. The old main is not told: when it comes back and
// sends, it is answered "I took over" and marks itself replaced. From there the
// owner can take back: the old main asks every server to follow it again, and
// the server that took over hands its current keys back and becomes a node.

export interface PromotionResult { ok: boolean; error?: string; adopted: string[]; failed: string[] }
interface Handover { keys?: unknown; meta?: unknown }

const ADOPT_TIMEOUT_MS = 6_000;

async function adoptPeer(node: NodeRecord, password: string): Promise<{ error: string | null; handover?: Handover }> {
  try {
    const res = await fetch(nodeUrl(node.address, '/api/node/adopt'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password, token: node.token }),
      signal: AbortSignal.timeout(ADOPT_TIMEOUT_MS),
      cache: 'no-store',
    });
    const body = await res.json().catch(() => null) as { error?: string; handover?: Handover } | null;
    if (res.ok) return { error: null, handover: body?.handover };
    return { error: body?.error ?? `answered ${res.status}` };
  } catch (e) {
    return { error: String(e).slice(0, 200) };
  }
}

/** Ask another server, with the takeover password, what it is and whom it follows. Changes nothing there. */
async function probePeer(address: string, password: string): Promise<{ state?: string; main?: string } | null> {
  try {
    const res = await fetch(nodeUrl(address, '/api/node/adopt'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password, probe: true }),
      signal: AbortSignal.timeout(4_000),
      cache: 'no-store',
    });
    return res.ok ? await res.json() as { state?: string; main?: string } : null;
  } catch {
    return null;
  }
}

/** Node side of that question. */
export function takeoverState(password: string): { state: 'node' | 'main'; main: string } | { error: string; status: number } {
  const role = nodeRole();
  if (!role && !promotedInfo()) return { error: 'Not found', status: 404 };
  if (!takeoverMatches(password, heldTakeover())) return { error: 'Unauthorized', status: 401 };
  const seen = role ? nodeSeen() : null;
  return role ? { state: 'node', main: seen?.mainIp ?? seen?.main ?? '' } : { state: 'main', main: '' };
}

/**
 * On a node: become the main. On a replaced main: take back. On a main: ask
 * again the nodes that did not follow it yet. The password is checked by the
 * caller's route (attempts limited) and again here.
 */
export async function promoteToMain(password: string): Promise<PromotionResult> {
  const role = nodeRole();
  const held = heldTakeover();
  if (!held) return { ok: false, error: 'No takeover password is set. Set one on the main server first.', adopted: [], failed: [] };
  if (!takeoverMatches(password, held)) return { ok: false, error: 'Wrong takeover password.', adopted: [], failed: [] };

  if (role) {
    const seen = nodeSeen();
    // Only one server may be the main. If another node already took over, or
    // already follows a different main than this one does, this node must
    // follow too, not become a second main. Servers that do not answer cannot
    // be asked; that is the case a takeover exists for.
    const myMain = seen?.mainIp ?? seen?.main ?? '';
    const peers = seen?.peers ?? [];
    const answers = await Promise.all(peers.map(peer => probePeer(peer.address, password)));
    for (let i = 0; i < peers.length; i++) {
      const answer = answers[i];
      const elsewhere = answer?.state === 'node' && !!answer.main && !!myMain && answer.main !== myMain;
      if (answer?.state === 'main' || elsewhere) {
        const who = answer?.state === 'main' ? peers[i].label : answer?.main ?? '';
        return {
          ok: false, adopted: [], failed: [],
          error: `Another server already took over as main: ${who}. Only one server can be the main. On that server, open Multi-Server and use "Ask nodes again" so that this node follows it.`,
        };
      }
    }
    const at = new Date().toISOString();
    const records: NodeRecord[] = [];
    for (const peer of seen?.peers ?? []) {
      const base = peer.label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'node';
      let id = base;
      for (let i = 2; records.some(n => n.id === id); i++) id = `${base}-${i}`;
      records.push({ id, label: peer.label, address: peer.address, token: newToken(), enabled: true, addedAt: at });
    }
    // From here this server is the main: it keeps the password hash as its own,
    // stops accepting key lists, and remembers the token of the main it took
    // over from, so that it can tell that main what happened.
    writeStateJson(TAKEOVER_FILE, held);
    writeStateJson(PROMOTED_FILE, { formerTokenHash: role.tokenHash, formerMain: seen?.main ?? '', at } satisfies PromotedInfo);
    saveNodes(records);
    dropState(NODE_ROLE_FILE, NODE_SEEN_FILE);
  }

  // Every server that is not following this one is asked to, all at once.
  const nodes = listNodes();
  const asked = await Promise.all(nodes.map(async node => (node.lastOk ? null : adoptPeer(node, password))));
  const adopted: string[] = [];
  const failed: string[] = [];
  const next = nodes.map((node, i) => {
    const answer = asked[i];
    if (!answer) return node;
    if (answer.error === null) { adopted.push(node.label); return { ...node, lastError: undefined }; }
    failed.push(node.label);
    return { ...node, lastSyncAt: new Date().toISOString(), lastOk: false, lastError: `did not follow this server: ${answer.error}`.slice(0, 300) };
  });
  saveNodes(next);

  // Taking back: the server that had taken over handed its keys back. They are
  // the current ones, so they are applied here before anything is sent.
  const handover = asked.find(a => a?.handover)?.handover;
  if (handover) {
    const parsed = parseNodeKeys(handover.keys);
    if ('keys' in parsed && parsed.keys.length > 0) await applyKeySyncLive(parsed.keys);
    try { applyMetaSync(handover.meta); } catch { /* names keep their last known value */ }
  }
  dropState(REPLACED_FILE);
  scheduleNodeSync(0);
  return { ok: true, adopted, failed };
}

/**
 * Node side of a takeover: follow a main that proved it holds the takeover
 * password. A server that itself took over answers too: it steps down, hands
 * its current keys to the caller and becomes a node again (taking back).
 */
export function adoptNewMain(password: string, token: string): { ok: true; handover?: Handover } | { error: string; status: number } {
  const role = nodeRole();
  const promoted = role ? null : promotedInfo();
  if (!role && !promoted) return { error: 'Not found', status: 404 };
  const held = heldTakeover();
  if (!takeoverMatches(password, held)) return { error: 'Unauthorized', status: 401 };
  if (!/^[A-Za-z0-9_-]{40,64}$/.test(token)) return { error: 'Token not accepted', status: 400 };
  if (role) {
    writeStateJson(NODE_ROLE_FILE, { ...role, tokenHash: hashToken(token) } satisfies NodeRole);
    return { ok: true };
  }
  const handover: Handover = { keys: desiredKeys(), meta: metaForNodes() };
  writeStateJson(NODE_ROLE_FILE, { tokenHash: hashToken(token), joinedAt: new Date().toISOString(), takeover: held ?? undefined } satisfies NodeRole);
  dropState(NODES_FILE, TAKEOVER_FILE, PROMOTED_FILE);
  return { ok: true, handover };
}

/** What the owner sees of a node: everything except its token. */
export type NodeView = Omit<NodeRecord, 'token'>;

export function nodeView(node: NodeRecord): NodeView {
  const { token: _token, ...rest } = node;
  void _token;
  return rest;
}

/**
 * Register a node on the main. The token is returned once, here, for the
 * join step on the node; afterwards it is never shown again.
 */
export function addNode(label: string, address: string): { node: NodeRecord } | { error: string } {
  const name = label.trim();
  const addr = address.trim().toLowerCase();
  if (!LABEL_RE.test(name)) return { error: 'Name: 1 to 40 letters, digits, spaces, dots, dashes' };
  if (!ADDRESS_RE.test(addr)) return { error: 'Address: a host or IP address, optionally with :port. Start it with https:// for a server reached by its name.' };
  const nodes = listNodes();
  if (nodes.some(n => n.address === addr)) return { error: 'A node with this address already exists' };
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'node';
  let id = base;
  for (let i = 2; nodes.some(n => n.id === id); i++) id = `${base}-${i}`;
  const node: NodeRecord = { id, label: name, address: addr, token: newToken(), enabled: true, addedAt: new Date().toISOString() };
  saveNodes([...nodes, node]);
  return { node };
}

export function removeNode(id: string): boolean {
  const nodes = listNodes();
  const rest = nodes.filter(n => n.id !== id);
  if (rest.length === nodes.length) return false;
  saveNodes(rest);
  return true;
}

// The send doubles as a heartbeat: a node that hears nothing for QUIET_AFTER_MS
// tells its owner that the main may be gone.
const RESYNC_AFTER_MS = 60_000;
export const QUIET_AFTER_MS = 15 * 60_000;

/** Called every minute by the server itself, and from a polled route: re-send when the last run is old. */
const ALERT_FILE = 'node_alert.json';

/** On a node, once a minute: tell the owner once when the main has gone quiet. */
function quietCheck(role: NodeRole, nowMs: number): void {
  const seen = nodeSeen();
  const heardAt = Date.parse(seen?.lastSyncAt ?? role.joinedAt);
  if (!Number.isFinite(heardAt) || nowMs - heardAt <= QUIET_AFTER_MS) return;
  if (readStateJson<{ at: string }>(ALERT_FILE)) return;
  try { writeStateJson(ALERT_FILE, { at: new Date(nowMs).toISOString() }); } catch { return; }
  const minutes = Math.round((nowMs - heardAt) / 60_000);
  void alertOwner(
    `Node ${seen?.label ?? ''} (${process.env.NEXT_PUBLIC_SERVER_IP ?? ''}): nothing heard from the main server ${seen?.mainIp ?? seen?.main ?? ''} for ${minutes} minutes. `
    + 'Keys keep working on this node. If the main is down or blocked, open Multi-Server on this node to take over.',
  );
}

export function syncNodesIfStale(nowMs = Date.now()): void {
  const role = nodeRole();
  if (role) { quietCheck(role, nowMs); return; }
  const stale = listNodes().some(n => n.enabled && (!n.lastSyncAt || nowMs - Date.parse(n.lastSyncAt) > RESYNC_AFTER_MS));
  if (stale) scheduleNodeSync(0);
}

let pending: ReturnType<typeof setTimeout> | null = null;

/** After a key change: sync shortly, once, however many changes arrive together. */
export function scheduleNodeSync(delayMs = 2000): void {
  if (pending || listNodes().length === 0) return;
  pending = setTimeout(() => {
    pending = null;
    syncAllNodes().catch(() => { /* recorded per node on the next run */ });
  }, delayMs);
  pending.unref?.();
}
