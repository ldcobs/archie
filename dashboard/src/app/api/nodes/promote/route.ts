import { NextRequest, NextResponse } from 'next/server';
import { requireApiRole } from '@/lib/auth';
import { clientAddress, loginKeys, loginRetryAfterSeconds, recordLoginFailure } from '@/lib/login-limit';
import { heldTakeover, promoteToMain, takeoverMatches } from '@/lib/nodes';

export const dynamic = 'force-dynamic';

// Turn this node into the main (see lib/nodes.ts). Owner only, and only with
// the takeover password that was set on the main. On a server that already is
// the main, the same call asks again the nodes that did not follow it yet.
export async function POST(req: NextRequest) {
  const auth = requireApiRole(req, 'owner');
  if ('response' in auth) return auth.response;

  const limitKeys = loginKeys('node-takeover', clientAddress(req.headers));
  const wait = loginRetryAfterSeconds(limitKeys);
  if (wait > 0) {
    return NextResponse.json({ error: 'Too many attempts. Try again later.' }, { status: 429, headers: { 'Retry-After': String(wait) } });
  }
  let body: { password?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Body must be JSON' }, { status: 400 });
  }
  const password = typeof body.password === 'string' ? body.password : '';
  if (!heldTakeover()) {
    return NextResponse.json({ error: 'No takeover password is set. Set one on the main server first.' }, { status: 409 });
  }
  if (!takeoverMatches(password)) {
    recordLoginFailure(limitKeys);
    return NextResponse.json({ error: 'Wrong takeover password.' }, { status: 401 });
  }
  const result = await promoteToMain(password);
  return NextResponse.json(result, { status: result.ok ? 200 : 409 });
}
