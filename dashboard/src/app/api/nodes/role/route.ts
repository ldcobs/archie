import { NextRequest, NextResponse } from 'next/server';
import { requireApiRole } from '@/lib/auth';
import { nodeRole, nodeSeen, QUIET_AFTER_MS, replacedInfo, serverRole } from '@/lib/nodes';

export const dynamic = 'force-dynamic';

// What this server is, for the line shown at the top of every page on a node.
export async function GET(req: NextRequest) {
  const auth = requireApiRole(req, 'viewer');
  if ('response' in auth) return auth.response;
  const role = serverRole();
  const seen = role === 'node' ? nodeSeen() : null;
  const heardAt = Date.parse(seen?.lastSyncAt ?? nodeRole()?.joinedAt ?? '');
  return NextResponse.json({
    role, label: seen?.label ?? '', number: seen?.number ?? 0, main: seen?.main ?? '',
    blocked: seen?.blocked === true,
    // Nothing heard from the main for a while: it may be down.
    quiet: role === 'node' && Number.isFinite(heardAt) && Date.now() - heardAt > QUIET_AFTER_MS,
    lastHeardAt: seen?.lastSyncAt ?? '',
    // On a main that a node took over from: who, and when.
    replaced: role === 'replaced' ? replacedInfo() : null,
  });
}
