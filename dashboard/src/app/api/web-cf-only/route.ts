import { NextRequest, NextResponse } from 'next/server';
import { requireApiRole } from '@/lib/auth';
import { getWebCfOnlyState, getWebCfOnlyStatus, setWebCfOnlyState } from '@/lib/web-cf-only';

export const dynamic = 'force-dynamic';

// Cloudflare adds this header to every request it passes on. A viewer who is
// not coming through Cloudflare would lose the dashboard by turning the rule
// on, so the page warns and the API refuses.
function viaCloudflare(req: NextRequest) {
  return !!req.headers.get('cf-ray');
}

function payload(req: NextRequest) {
  const state = getWebCfOnlyState();
  const status = getWebCfOnlyStatus();
  return {
    // Until a choice is stored here, the installer's setting is in force.
    enabled: state ? state.enabled : status?.enabled === true,
    updated_at: state?.updated_at ?? '',
    status,
    viaCloudflare: viaCloudflare(req),
  };
}

export async function GET(req: NextRequest) {
  const auth = requireApiRole(req, 'operator');
  if ('response' in auth) return auth.response;
  return NextResponse.json(payload(req));
}

// Changing it can cut the dashboard off, so it takes an admin.
export async function POST(req: NextRequest) {
  const auth = requireApiRole(req, 'admin');
  if ('response' in auth) return auth.response;
  try {
    const body = await req.json() as Record<string, unknown>;
    const enabled = body.enabled === true;
    if (enabled && !viaCloudflare(req)) {
      return NextResponse.json(
        { error: 'You are not reaching this page through Cloudflare. Turning this on would cut you off.' },
        { status: 400 },
      );
    }
    setWebCfOnlyState(enabled);
    return NextResponse.json(payload(req));
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
