import { NextRequest, NextResponse } from 'next/server';
import { requireApiRole } from '@/lib/auth';
import { createInbound, getManagedInbounds } from '@/lib/inbound-config';
import { roleAtLeast } from '@/lib/auth';

// Values that let someone connect as a user or impersonate the server.
const SECRET_KEYS = new Set(['privateKey', 'password', 'pass', 'id', 'key', 'secretKey', 'psk', 'shortIds', 'seed']);
const HIDDEN = '(hidden)';

function withoutSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutSecrets);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) =>
      [k, SECRET_KEYS.has(k) && v !== undefined && v !== null && v !== '' ? HIDDEN : withoutSecrets(v)]));
  }
  return value;
}

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const auth = requireApiRole(req, 'viewer');
  if ('response' in auth) return auth.response;

  try {
    const { inbounds, configPath, writable } = getManagedInbounds();
    // The raw configuration holds the server's private key and every user's
    // credentials. Accounts that cannot edit inbounds (viewers) get the same
    // list with those values hidden.
    const visible = roleAtLeast(auth.user.role, 'operator') ? inbounds : withoutSecrets(inbounds);
    return NextResponse.json({ ok: true, inbounds: visible, configPath, writable });
  } catch (err) {
    return NextResponse.json({ ok: false, inbounds: [], error: String(err) }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const auth = requireApiRole(req, 'operator');
  if ('response' in auth) return auth.response;

  try {
    const body = await req.json() as { inbound?: Record<string, unknown> };
    if (!body?.inbound) {
      return NextResponse.json({ error: 'Missing inbound payload' }, { status: 400 });
    }
    const inbound = createInbound(body.inbound);
    return NextResponse.json({ ok: true, inbound }, { status: 201 });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 400 });
  }
}
