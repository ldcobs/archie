// ── Latest published release ──────────────────────────────────────────────────
// Asks GitHub which Archie release is the newest, so the Packages page can say
// and the menu can say when this server is behind. One small request, at most
// every 12 hours, made only while someone is signed in to the dashboard.
// UPDATE_CHECK=off turns it off.

export const RELEASES_URL = 'https://github.com/ldcobs/archie/releases/latest';
const API_URL = 'https://api.github.com/repos/ldcobs/archie/releases/latest';
const OK_TTL_MS = 12 * 60 * 60 * 1000;
const FAIL_TTL_MS = 30 * 60 * 1000;
const VERSION_RE = /^v?(\d+)\.(\d+)\.(\d+)$/;

export interface LatestRelease {
  status: 'current' | 'behind' | 'unknown' | 'off';
  latest: string | null;     // e.g. "0.1.13"
  checkedAt: string | null;  // ISO time of the answer shown
  url: string;
}

let cached: { at: number; latest: string | null } | null = null;

function parts(v: string): [number, number, number] | null {
  const m = VERSION_RE.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** True when `latest` is a higher version than `installed`. */
export function isNewer(latest: string, installed: string): boolean {
  const a = parts(latest), b = parts(installed);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
}

async function fetchLatest(): Promise<string | null> {
  try {
    const res = await fetch(API_URL, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'archie-dashboard' },
      signal: AbortSignal.timeout(4000),
      cache: 'no-store',
    });
    if (!res.ok) return null;
    const tag = String(((await res.json()) as { tag_name?: unknown }).tag_name ?? '');
    const p = parts(tag);
    return p ? p.join('.') : null;
  } catch {
    return null;
  }
}

export async function latestRelease(installed: string): Promise<LatestRelease> {
  const off = ['off', 'false', '0', 'no'].includes((process.env.UPDATE_CHECK ?? 'on').trim().toLowerCase());
  if (off) return { status: 'off', latest: null, checkedAt: null, url: RELEASES_URL };

  const now = Date.now();
  if (!cached || now - cached.at > (cached.latest ? OK_TTL_MS : FAIL_TTL_MS)) {
    cached = { at: now, latest: await fetchLatest() };
  }
  const { latest, at } = cached;
  return {
    status: !latest ? 'unknown' : isNewer(latest, installed) ? 'behind' : 'current',
    latest,
    checkedAt: latest ? new Date(at).toISOString() : null,
    url: RELEASES_URL,
  };
}
