import { NextRequest, NextResponse } from 'next/server';
import { requireApiRole } from '@/lib/auth';
import { getSshGeoState, getSshGeoStatus, setSshGeoState } from '@/lib/ssh-geo';

export const dynamic = 'force-dynamic';

function payload(req: NextRequest) {
  // Behind a CDN this header carries the viewer's country, which lets the page
  // warn before the viewer saves a list that excludes themselves.
  const viewer = (req.headers.get('cf-ipcountry') ?? '').toUpperCase();
  return {
    state: getSshGeoState(),
    status: getSshGeoStatus(),
    viewerCountry: /^[A-Z]{2}$/.test(viewer) && viewer !== 'XX' ? viewer : null,
  };
}

export async function GET(req: NextRequest) {
  const auth = requireApiRole(req, 'operator');
  if ('response' in auth) return auth.response;
  return NextResponse.json(payload(req));
}

export async function POST(req: NextRequest) {
  const auth = requireApiRole(req, 'operator');
  if ('response' in auth) return auth.response;
  try {
    const body = await req.json() as Record<string, unknown>;
    setSshGeoState(body);
    return NextResponse.json(payload(req));
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
