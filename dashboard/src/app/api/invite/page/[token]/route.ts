import { NextResponse } from 'next/server';
import { getInvitePageData } from '@/lib/invite-tokens';
import { inviteBaseUrl } from '@/lib/invite-url';
import { wgNow } from '@/lib/wireguard';

export const dynamic = 'force-dynamic';

export async function GET(
  req: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  const { token } = await params;
  const baseUrl = inviteBaseUrl(req);
  await wgNow();   // the WireGuard download is offered from this server's last answer
  const data = getInvitePageData(token, baseUrl);
  if (!data) return NextResponse.json({ error: 'Invalid invite link.' }, { status: 404 });
  return NextResponse.json(data);
}
