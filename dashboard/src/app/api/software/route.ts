import { NextRequest, NextResponse } from 'next/server';
import { requireApiRole } from '@/lib/auth';
import inventory from '@/lib/software-inventory.json';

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
  });
}
