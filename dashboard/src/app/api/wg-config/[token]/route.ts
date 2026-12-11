import { NextResponse } from 'next/server';
import { listAllClients as listClients, wireguardConf } from '@/lib/xray-config';
import { loadMeta } from '@/lib/user-meta';
import { otherServers } from '@/lib/nodes';
import { wgNow } from '@/lib/wireguard';
import { goneKeyResponse, resolveKeyAccess } from '@/lib/key-access';

export const dynamic = 'force-dynamic';

/** A tunnel name the WireGuard apps accept: at most 15 of a few characters. */
function tunnelName(...parts: string[]): string {
  return parts.join('-').toLowerCase().replace(/[^a-z0-9-]+/g, '').replace(/^-+|-+$/g, '').slice(0, 15) || 'vpn';
}

export async function GET(
  req: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  const { token } = await params;

  const clients = listClients();
  const metaStore = loadMeta();
  const access = resolveKeyAccess(token, clients, metaStore);
  if (!access.ok) {
    return NextResponse.json(
      goneKeyResponse(access.message, { reason: access.reason }),
      { status: 410 },
    );
  }

  const client = access.client;
  // ?server=<name>: the same client on another server of the set.
  const wanted = new URL(req.url).searchParams.get('server');
  const other = wanted ? otherServers().find(o => o.label === wanted) : undefined;
  if (wanted && !other) {
    return new NextResponse('WireGuard config not available for that server', { status: 404 });
  }
  await wgNow();
  const conf = wireguardConf(client.email, other?.link);
  if (!conf) {
    return new NextResponse('WireGuard config not available for this user', { status: 404 });
  }

  const name = client.email.split('@')[0];
  const file = other ? tunnelName(other.label, name) : `ldc-vpn-${name}`;
  return new NextResponse(conf, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Disposition': `attachment; filename="${file}.conf"`,
    },
  });
}
