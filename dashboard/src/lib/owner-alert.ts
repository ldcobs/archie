const VPN_API_URL   = process.env.VPN_API_URL          ?? 'http://vpn-api-v3:5900';
const VPN_API_TOKEN = process.env.VPN_API_V3_TOKEN     ?? '';
const VPN_API_BASE  = process.env.VPN_API_INTERNAL_URL ?? VPN_API_URL;

/**
 * A plain message to the owner through this server's own API, which holds the
 * Telegram settings. Returns false when nothing was sent (no Telegram set up,
 * or the API did not answer); the caller never depends on it.
 */
export async function alertOwner(text: string): Promise<boolean> {
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (VPN_API_TOKEN) headers.Authorization = `Bearer ${VPN_API_TOKEN}`;
    const res = await fetch(`${VPN_API_BASE}/vpn-api/notify`, {
      method: 'POST', headers, body: JSON.stringify({ text: text.slice(0, 600) }),
      signal: AbortSignal.timeout(5_000), cache: 'no-store',
    });
    if (!res.ok) return false;
    const body = await res.json().catch(() => null) as { sent?: boolean } | null;
    return body?.sent === true;
  } catch {
    return false;
  }
}

/**
 * Add a key to, or take it out of, the running Xray through this server's own
 * API, in every inbound the configuration lists it in. No restart. Returns
 * false when the API did not confirm it.
 */
export async function setXrayUserLive(email: string, action: 'enable' | 'disable'): Promise<boolean> {
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (VPN_API_TOKEN) headers.Authorization = `Bearer ${VPN_API_TOKEN}`;
    const res = await fetch(`${VPN_API_BASE}/vpn-api/xray/user/${action}`, {
      method: 'POST', headers, body: JSON.stringify({ email }),
      signal: AbortSignal.timeout(10_000), cache: 'no-store',
    });
    if (!res.ok) return false;
    const body = await res.json().catch(() => null) as { ok?: boolean } | null;
    return body?.ok !== false;
  } catch {
    return false;
  }
}
