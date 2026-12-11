import { NextRequest, NextResponse } from 'next/server';
import { clientAddress, loginKeys, loginRetryAfterSeconds, recordLoginFailure } from '@/lib/login-limit';
import { adoptNewMain, nodeRole, promotedInfo, takeoverState } from '@/lib/nodes';

export const dynamic = 'force-dynamic';

// Node side of a takeover (see lib/nodes.ts). Another node that the owner
// promoted asks this one to follow it. Reachable without a session, so it
// answers "not found" unless this server is a node (or took over from a main
// that is now taking back), limits wrong attempts, and accepts only a caller
// that gives the takeover password.
export async function POST(req: NextRequest) {
  if (!nodeRole() && !promotedInfo()) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  const limitKeys = loginKeys('node-takeover', clientAddress(req.headers));
  const wait = loginRetryAfterSeconds(limitKeys);
  if (wait > 0) {
    return NextResponse.json({ error: 'Too many attempts' }, { status: 429, headers: { 'Retry-After': String(wait) } });
  }

  let body: { password?: unknown; token?: unknown; probe?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Body must be JSON' }, { status: 400 });
  }
  const password = typeof body.password === 'string' ? body.password : '';
  if (body.probe === true) {
    // A node about to take over asks what this server is; nothing changes here.
    const state = takeoverState(password);
    if ('error' in state) {
      if (state.status === 401) recordLoginFailure(limitKeys);
      return NextResponse.json({ error: state.error }, { status: state.status });
    }
    return NextResponse.json(state);
  }
  const result = adoptNewMain(password, typeof body.token === 'string' ? body.token : '');
  if ('error' in result) {
    if (result.status === 401) recordLoginFailure(limitKeys);
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  return NextResponse.json({ ok: true, handover: result.handover });
}
