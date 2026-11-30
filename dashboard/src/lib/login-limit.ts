// ── Sign-in attempt limit ─────────────────────────────────────────────────────
// Slows down password guessing. Failed sign-ins are counted per account name
// and per client address inside a sliding window; once a counter is full,
// further attempts are refused until the oldest failure leaves the window.
//
// The per-account counter is the one that cannot be side-stepped: the client
// address comes from a request header when no reverse proxy sits in front
// (Direct mode), and a header can be invented. The price is that someone who
// keeps guessing at one account name can keep that account waiting; a restart
// of the dashboard container clears the counters.
//
// Counters live in memory only: one dashboard process per install.

const WINDOW_MS = 15 * 60 * 1000;
export const MAX_FAILURES_PER_ACCOUNT = 10;
export const MAX_FAILURES_PER_ADDRESS = 30;
const MAX_TRACKED_KEYS = 20_000;

const failures = new Map<string, number[]>();

function recent(key: string, now: number): number[] {
  const list = (failures.get(key) ?? []).filter(t => now - t < WINDOW_MS);
  if (list.length) failures.set(key, list);
  else failures.delete(key);
  return list;
}

function limitFor(key: string): number {
  return key.startsWith('a:') ? MAX_FAILURES_PER_ACCOUNT : MAX_FAILURES_PER_ADDRESS;
}

export function loginKeys(username: string, address: string): string[] {
  const keys = [`a:${username.slice(0, 128)}`];
  if (address) keys.push(`i:${address.slice(0, 64)}`);
  return keys;
}

/** Seconds the caller must wait, or 0 when another attempt is allowed. */
export function loginRetryAfterSeconds(keys: string[], now = Date.now()): number {
  let wait = 0;
  for (const key of keys) {
    const list = recent(key, now);
    if (list.length >= limitFor(key)) {
      wait = Math.max(wait, Math.ceil((list[0] + WINDOW_MS - now) / 1000));
    }
  }
  return wait;
}

export function recordLoginFailure(keys: string[], now = Date.now()): void {
  if (failures.size > MAX_TRACKED_KEYS) {
    for (const key of [...failures.keys()]) recent(key, now);
    // Still full after dropping expired entries: forget the oldest half rather
    // than grow without bound.
    if (failures.size > MAX_TRACKED_KEYS) {
      for (const key of [...failures.keys()].slice(0, failures.size >> 1)) failures.delete(key);
    }
  }
  for (const key of keys) {
    const list = recent(key, now);
    list.push(now);
    failures.set(key, list);
  }
}

/** A successful sign-in clears the account counter (not the address counter). */
export function clearLoginFailures(username: string): void {
  failures.delete(`a:${username.slice(0, 128)}`);
}

/** Best-effort client address: the nearest proxy's view, else the socket. */
export function clientAddress(headers: Headers): string {
  const real = headers.get('x-real-ip')?.trim();
  if (real) return real;
  const forwarded = headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return forwarded ?? '';
}
