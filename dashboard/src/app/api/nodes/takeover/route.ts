import { NextRequest, NextResponse } from 'next/server';
import { requireApiRole } from '@/lib/auth';
import { scheduleNodeSync, setTakeoverPassword } from '@/lib/nodes';

export const dynamic = 'force-dynamic';

// Set the takeover password: the one that lets the owner turn a node into the
// main if this server is lost. Only a salted hash is kept, here and on nodes.
export async function POST(req: NextRequest) {
  const auth = requireApiRole(req, 'owner');
  if ('response' in auth) return auth.response;
  let body: { password?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Body must be JSON' }, { status: 400 });
  }
  const done = setTakeoverPassword(typeof body.password === 'string' ? body.password : '');
  if ('error' in done) return NextResponse.json({ error: done.error }, { status: 400 });
  scheduleNodeSync(0);
  return NextResponse.json({ ok: true });
}
