import { NextResponse } from 'next/server';
import { listAllClients as listClients, wireguardConf } from '@/lib/xray-config';
import { loadMeta } from '@/lib/user-meta';
import { goneKeyResponse, resolveKeyAccess } from '@/lib/key-access';

export const dynamic = 'force-dynamic';

export async function GET(
  _req: Request,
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
  const conf = wireguardConf(client.email);
  if (!conf) {
    return new NextResponse('WireGuard config not available for this user', { status: 404 });
  }

  const name = client.email.split('@')[0];
  return new NextResponse(conf, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Disposition': `attachment; filename="ldc-vpn-${name}.conf"`,
    },
  });
}
