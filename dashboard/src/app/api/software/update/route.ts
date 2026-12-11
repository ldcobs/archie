import { NextRequest, NextResponse } from 'next/server';
import { requireApiRole } from '@/lib/auth';
import inventory from '@/lib/software-inventory.json';
import { latestRelease } from '@/lib/latest-release';

export const dynamic = 'force-dynamic';

// Whether a newer release has been published, for the notice in the menu and
// on the Dashboard page. The answer is kept for 12 hours (see
// latest-release.ts), so this asks GitHub at most twice a day.
export async function GET(req: NextRequest) {
  const auth = requireApiRole(req, 'viewer');
  if ('response' in auth) return auth.response;
  const update = await latestRelease(inventory.version);
  return NextResponse.json({ installed: inventory.version, status: update.status, latest: update.latest, url: update.url });
}
