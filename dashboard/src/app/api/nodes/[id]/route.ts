import { NextRequest, NextResponse } from 'next/server';
import { requireApiRole } from '@/lib/auth';
import { nodeView, removeNode, setNodeBlocked, syncAllNodes } from '@/lib/nodes';

export const dynamic = 'force-dynamic';

// Stop driving a node. Its keys stay on it as they are; it is no longer sent
// changes and its routes leave the profiles.
export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = requireApiRole(req, 'admin');
  if ('response' in auth) return auth.response;
  const { id } = await ctx.params;
  if (!removeNode(id)) return NextResponse.json({ error: 'Node not found' }, { status: 404 });
  return NextResponse.json({ removed: id });
}

// Take a node out of service or put it back. A blocked node is sent an empty
// key list, so nobody can connect through it until it is unblocked.
export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = requireApiRole(req, 'admin');
  if ('response' in auth) return auth.response;
  let body: { blocked?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Body must be JSON' }, { status: 400 });
  }
  if (typeof body.blocked !== 'boolean') return NextResponse.json({ error: 'blocked must be true or false' }, { status: 400 });
  const { id } = await ctx.params;
  if (!setNodeBlocked(id, body.blocked)) return NextResponse.json({ error: 'Node not found' }, { status: 404 });
  const nodes = await syncAllNodes();
  return NextResponse.json({ nodes: nodes.map(nodeView) });
}
