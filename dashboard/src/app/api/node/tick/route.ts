import { NextResponse } from 'next/server';
import { syncNodesIfStale } from '@/lib/nodes';

export const dynamic = 'force-dynamic';

// Called by this server itself once a minute (see instrumentation.ts), so a
// main keeps sending its key list to its nodes when nobody has the dashboard
// open. Reachable without a session and takes no input: all a caller can do is
// make a send happen that was due anyway, at most once a minute. On a server
// that drives no nodes it does nothing.
export async function POST() {
  syncNodesIfStale();
  return NextResponse.json({ ok: true });
}
