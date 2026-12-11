import { NextRequest, NextResponse } from 'next/server';
import { requireApiRole } from '@/lib/auth';
import { flag, geo, geolocateBatch } from '@/lib/geo';
import { addNode, heldTakeover, listNodes, nodeRole, nodeSeen, nodeView, PRODUCT_VERSION, QUIET_AFTER_MS, replacedInfo, serverRole } from '@/lib/nodes';

export const dynamic = 'force-dynamic';

// The nodes this server drives (see lib/nodes.ts). Tokens never leave the
// server except once, in the answer to the request that creates a node.
export async function GET(req: NextRequest) {
  const auth = requireApiRole(req, 'admin');
  if ('response' in auth) return auth.response;
  const role = serverRole();
  const seen = role === 'node' ? nodeSeen() : null;
  const nodes = listNodes().map(nodeView);
  const selfIp = process.env.NEXT_PUBLIC_SERVER_IP ?? '';
  // Country of each server, from its public address. Nothing is looked up when
  // the operator switched lookups off; the boxes then simply carry no flag.
  await geolocateBatch([selfIp, seen?.mainIp ?? '', ...nodes.map(n => n.publicIp ?? '')].filter(Boolean)).catch(() => {});
  const where = (ip?: string) => {
    const g = ip ? geo(ip) : null;
    return { ip: ip ?? '', flag: g?.cc ? flag(g.cc) : '', place: g ? [g.city, g.country].filter(Boolean).join(', ') : '' };
  };
  // A node that has heard nothing for a while tells its owner the main may be gone.
  const heardAt = Date.parse(seen?.lastSyncAt ?? nodeRole()?.joinedAt ?? '');
  const quiet = role === 'node' && Number.isFinite(heardAt) && Date.now() - heardAt > QUIET_AFTER_MS;
  const joined = role === 'node' ? { joinedAt: nodeRole()?.joinedAt ?? '', seen, main: where(seen?.mainIp), quiet } : undefined;
  return NextResponse.json({
    role, self: where(selfIp), nodes: nodes.map(n => ({ ...n, ...where(n.publicIp) })), joined, version: PRODUCT_VERSION,
    takeoverSet: heldTakeover() !== null, isOwner: auth.user.role === 'owner',
    replaced: role === 'replaced' ? replacedInfo() : null,
  });
}

export async function POST(req: NextRequest) {
  const auth = requireApiRole(req, 'admin');
  if ('response' in auth) return auth.response;
  let body: { label?: unknown; address?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Body must be JSON' }, { status: 400 });
  }
  if (nodeRole()) return NextResponse.json({ error: 'This server is a node. Add servers on the main server.' }, { status: 409 });
  if (replacedInfo()) return NextResponse.json({ error: 'Another server took over as main. Take back first.' }, { status: 409 });
  const made = addNode(String(body?.label ?? ''), String(body?.address ?? ''));
  if ('error' in made) return NextResponse.json({ error: made.error }, { status: 400 });
  return NextResponse.json({ node: nodeView(made.node), token: made.node.token }, { status: 201 });
}
