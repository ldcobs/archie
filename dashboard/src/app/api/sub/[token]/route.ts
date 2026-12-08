import { NextResponse } from 'next/server';
import { listAllClients as listClients, protocolUri } from '@/lib/xray-config';
import { serverConfig } from '@/lib/server-config';
import { loadMeta, patchMeta } from '@/lib/user-meta';
import { stableProtocols, toClashYaml, toSingBoxJson } from '@/lib/sub-formats';
import { goneKeyResponse, resolveKeyAccess } from '@/lib/key-access';
import { currentPin, pinRing, profileMode } from '@/lib/route-pin';

export const dynamic = 'force-dynamic';

const PROTOCOL_NAMES: Record<string, string> = {
  'vless-reality':     'VLESS Reality',
  'vmess-ws-tls':      'VMess WS',
  'vmess-grpc-tls':    'VMess gRPC',
  'trojan-tls':        'Trojan TLS',
  'trojan-ws-tls':     'Trojan WS',
  'vless-ws-tls':      'VLESS WS',
  'vless-grpc-tls':    'VLESS gRPC',
  'shadowsocks':       'Shadowsocks',
  'hysteria2':         'Hysteria2',
  'wireguard':         'WireGuard',
  'vless-xhttp-tls':   'VLESS XHTTP',
  'vmess-xhttp-tls':   'VMess XHTTP',
  'vless-httpupgrade': 'VLESS HTTPUpgrade',
  'vmess-httpupgrade': 'VMess HTTPUpgrade',
  'vless-mkcp':        'VLESS mKCP',
  'vmess-mkcp':        'VMess mKCP',
};

function detectClient(ua: string): string {
  const u = ua.toLowerCase();
  if (u.includes('hiddify'))      return 'Hiddify';
  if (u.includes('shadowrocket')) return 'Shadowrocket';
  if (u.includes('v2rayn/'))      return 'v2rayN';
  if (u.includes('v2rayng'))      return 'v2rayNG';
  if (u.includes('nekobox'))      return 'NekoBox';
  if (u.includes('nekoray'))      return 'NekoRay';
  if (u.includes('sing-box'))     return 'sing-box';
  if (u.includes('foxray'))       return 'FoXray';
  if (u.includes('streisand'))    return 'Streisand';
  if (u.includes('clash'))        return 'Clash';
  if (u.includes('amnezia'))      return 'AmneziaVPN';
  if (u.includes('quantumult'))   return 'Quantumult X';
  if (u.includes('surge'))        return 'Surge';
  if (u.includes('loon'))         return 'Loon';
  if (u.includes('stash'))        return 'Stash';
  return 'Unknown';
}

export async function GET(
  req: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  const { token } = await params;
  const uuid = token;
  const query = new URL(req.url).searchParams;

  const clients = listClients();
  const metaStore = loadMeta();
  const access = resolveKeyAccess(uuid, clients, metaStore);
  if (!access.ok) {
    return NextResponse.json(
      goneKeyResponse(access.message, { reason: access.reason }),
      {
        status: 410,
        headers: {
          'Cache-Control': 'no-store',
          'Profile-Update-Interval': '6',
          'Subscription-Userinfo': 'expire=0',
        },
      },
    );
  }

  const client = access.client;
  const meta = metaStore[uuid];

  // Log subscription fetch
  const ua = req.headers.get('user-agent') ?? '';

  // "format=stable" / "pick=stable": every route once, in a fixed order, with
  // a rule that moves on only when a route fails. For apps that follow a rule
  // sent in the profile; the common ones do not.
  const asked = query.get('format') ?? 'raw';
  const stable = asked === 'stable' || query.get('pick') === 'stable';
  const format = asked === 'stable' ? 'singbox' : asked;
  if (meta) {
    patchMeta(uuid, {
      lastSubFetch:     new Date().toISOString(),
      subFetchCount:    (meta.subFetchCount ?? 0) + 1,
      detectedClient:   detectClient(ua),
      detectedClientRaw: ua.slice(0, 200),
    });
  }

  const label = meta?.displayName
    ? `${meta.displayName} - ${serverConfig.brandName}`
    : `${client.email} - ${serverConfig.brandName}`;

  const offered: string[] = meta?.protocols?.length ? meta.protocols : ['vless-reality'];
  // Keys with a profile mode (see route-pin.ts): "spread" gets every distinct
  // route except Hysteria2 and leaves the choice to the app's own testing;
  // "one-route" gets the single route the server has chosen. Both ask the
  // app to come back every hour so a change reaches it without the user.
  const mode = profileMode(client.email);
  // The requester's own address: the CDN's header when the request came
  // through it, else the nearest proxy's view.
  const requester = req.headers.get('cf-connecting-ip')?.trim()
    || req.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
    || req.headers.get('x-real-ip')?.trim()
    || '';
  const pin = mode === 'one-route'
    ? currentPin(client.email, offered, requester, serverConfig.serverIp)
    : null;
  const spread = mode === 'spread' ? pinRing(offered) : [];
  const protocols: string[] = pin ? [pin.route] : spread.length ? spread : offered;
  const uris = (stable ? stableProtocols(protocols) : protocols)
    .map(p => {
      const name = PROTOCOL_NAMES[p] ?? p;
      const serverLabel = `${label} · ${name}`;
      return protocolUri(p, uuid, serverLabel, client.email);
    })
    .filter((u): u is string => u !== null);

  const userinfoParts: string[] = [];
  if (meta?.trafficLimitGB && meta.trafficLimitGB > 0) {
    userinfoParts.push(`total=${Math.round(meta.trafficLimitGB * 1e9)}`);
  }
  if (meta?.expiresAt) {
    userinfoParts.push(`expire=${Math.round(new Date(meta.expiresAt).getTime() / 1000)}`);
  }

  const displayName = meta?.displayName ?? client.email;
  const commonHeaders = {
    'Cache-Control': 'no-store',
    'Profile-Title': `${serverConfig.brandName} - ${displayName}`,
    'Profile-Update-Interval': mode ? '1' : '6',
    'Support-URL': `https://${serverConfig.serverDomain}`,
    ...(userinfoParts.length > 0 ? { 'Subscription-Userinfo': userinfoParts.join('; ') } : {}),
  };

  if (format === 'clash') {
    const yaml = toClashYaml(protocols, uuid, displayName, client.email, { stable });
    return new NextResponse(yaml, {
      headers: {
        ...commonHeaders,
        'Content-Type': 'text/yaml; charset=utf-8',
        'Content-Disposition': `attachment; filename="${client.email}.yaml"`,
      },
    });
  }

  if (format === 'singbox') {
    const json = toSingBoxJson(protocols, uuid, displayName, client.email, { stable });
    return new NextResponse(json, {
      headers: {
        ...commonHeaders,
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="${client.email}.json"`,
      },
    });
  }

  // Default: raw base64 URI list
  const body = Buffer.from(uris.join('\n') + '\n').toString('base64');
  return new NextResponse(body, {
    headers: {
      ...commonHeaders,
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Disposition': `attachment; filename="${client.email}.txt"`,
    },
  });
}
