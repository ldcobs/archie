import { NextRequest, NextResponse } from 'next/server';
import { parseOtherServers } from '@/lib/link-server';
import { parseWgClients, wgSync } from '@/lib/wireguard';
import { nodeReport } from '@/lib/node-report';
import {
  applyKeySyncLive, applyMetaSync, nodeRole, offeredProtocols, ownLink, parseNodeKeys, parsePeers, PRODUCT_VERSION, recordSeen, rememberTakeover, tokenMatches, tookOverFrom,
} from '@/lib/nodes';

export const dynamic = 'force-dynamic';

// Node side of key sync (see lib/nodes.ts). The main server posts the whole
// key list; this server makes its own keys match. Answers "not found" unless
// this server has been joined to a main, and refuses any caller that does not
// hold the token given at join time.
export async function POST(req: NextRequest) {
  const role = nodeRole();
  const auth = req.headers.get('authorization') ?? '';
  const presented = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!role) {
    // A server that took over as main tells its former main so, and nobody else anything.
    const took = tookOverFrom(presented);
    if (took) return NextResponse.json({ error: 'This server took over as main', replaced: true, ...took }, { status: 409 });
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
  if (!presented || !tokenMatches(presented, role.tokenHash)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  let body: {
    keys?: unknown; allowEmpty?: unknown; blocked?: unknown; from?: unknown; fromIp?: unknown;
    label?: unknown; number?: unknown; takeover?: unknown; meta?: unknown; peers?: unknown; servers?: unknown; version?: unknown; wgClients?: unknown;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Body must be JSON' }, { status: 400 });
  }
  const parsed = parseNodeKeys(body?.keys);
  if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });

  const result = await applyKeySyncLive(parsed.keys, body.allowEmpty === true);
  if (result.ok) {
    recordSeen({
      main: typeof body.from === 'string' ? body.from.replace(/[^\w.:-]/g, '') : '',
      keys: parsed.keys.length,
      mainIp: typeof body.fromIp === 'string' ? body.fromIp : '',
      label: typeof body.label === 'string' ? body.label : '',
      number: typeof body.number === 'number' ? body.number : 0,
      blocked: body.blocked === true,
      peers: parsePeers(body.peers),
      servers: parseOtherServers(body.servers),
      mainVersion: typeof body.version === 'string' ? body.version : '',
    });
    rememberTakeover(body.takeover);
    try { applyMetaSync(body.meta); } catch { /* names and groups catch up on the next send */ }
  }
  // The main's WireGuard clients, when it sent them (an older main does not).
  // A failure here never fails the key list: it is reported back on its own.
  const wg = result.ok && Array.isArray(body.wgClients) ? await wgSync(parseWgClients(body.wgClients)) : undefined;
  // Sent back: the node's own public address (so the main can show where this
  // server is), its numbers, how clients reach it (for the shared profile) and
  // the version it runs.
  const report = await nodeReport().catch(() => undefined);
  return NextResponse.json(
    { ...result, protocols: offeredProtocols(), publicIp: process.env.NEXT_PUBLIC_SERVER_IP ?? '', report, link: ownLink(), version: PRODUCT_VERSION, wg },
    { status: result.ok ? 200 : 409 },
  );
}
