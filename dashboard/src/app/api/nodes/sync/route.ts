import { NextRequest, NextResponse } from 'next/server';
import { requireApiRole } from '@/lib/auth';
import { nodeView, syncAllNodes } from '@/lib/nodes';

export const dynamic = 'force-dynamic';

// Send the key list to every node now and report how each one answered.
export async function POST(req: NextRequest) {
  const auth = requireApiRole(req, 'admin');
  if ('response' in auth) return auth.response;
  const nodes = await syncAllNodes();
  return NextResponse.json({ nodes: nodes.map(nodeView) });
}
