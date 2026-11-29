import { readStateJson } from './state-storage';

// Hysteria2 sessions are not in the Xray access log. The host poller writes
// the users with an open Hysteria session to this file every few seconds; a
// report older than MAX_AGE_MS is ignored so a stopped job cannot pin users
// online. Value: when the user's newest open session started (ms), or 0.
const STATE_FILE = 'hysteria_online.json';
const MAX_AGE_MS = 90_000;

type Entry = number | { sessions?: number; since?: string };
interface HysteriaOnline { updated_at?: string; users?: Record<string, Entry> }

export function hysteriaOnlineUsers(nowMs = Date.now()): Map<string, number> {
  const out = new Map<string, number>();
  const data = readStateJson<HysteriaOnline>(STATE_FILE) ?? {};
  const at = Date.parse(data.updated_at ?? '');
  if (!Number.isFinite(at) || nowMs - at > MAX_AGE_MS) return out;
  for (const [user, entry] of Object.entries(data.users ?? {})) {
    const sessions = typeof entry === 'number' ? entry : Number(entry?.sessions ?? 0);
    if (!(sessions > 0)) continue;
    const since = typeof entry === 'number' ? NaN : Date.parse(entry?.since ?? '');
    out.set(user, Number.isFinite(since) ? since : 0);
  }
  return out;
}
