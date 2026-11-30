import { NextRequest, NextResponse } from 'next/server';
import { requireApiRole } from '@/lib/auth';
import inventory from '@/lib/software-inventory.json';
import { latestRelease } from '@/lib/latest-release';

export const dynamic = 'force-dynamic';

// Product version, bundled software packages and the advisories known for
// them when the release was built. Signed-in accounts only: the list tells a
// reader exactly which package versions this server runs.
export async function GET(req: NextRequest) {
  const auth = requireApiRole(req, 'viewer');
  if ('response' in auth) return auth.response;
  return NextResponse.json({
    ...inventory,
    runtime: { node: process.version },
    // Whether a newer Archie release has been published (see latest-release.ts).
    update: await latestRelease(inventory.version),
  });
}
