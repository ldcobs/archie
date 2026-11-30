import { NextRequest, NextResponse } from 'next/server';
import { requireApiRole } from '@/lib/auth';
import { GeoSettingsError, redactedGeoSettings, saveGeoSettings } from '@/lib/geo-settings';

// Location-lookup settings (the key itself is never returned).
export async function GET(req: NextRequest) {
  const auth = requireApiRole(req, 'admin');
  if ('response' in auth) return auth.response;
  return NextResponse.json({ geo: redactedGeoSettings() });
}

// Turn lookups on or off; set, replace or remove ({ apiKey: '' }) the key.
export async function POST(req: NextRequest) {
  const auth = requireApiRole(req, 'admin');
  if ('response' in auth) return auth.response;

  const body = await req.json().catch(() => ({}));
  try {
    saveGeoSettings({
      enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
      apiKey: typeof body.apiKey === 'string' ? body.apiKey : undefined,
    });
  } catch (e) {
    if (e instanceof GeoSettingsError) {
      return NextResponse.json({ error: e.message }, { status: 400 });
    }
    throw e;
  }
  return NextResponse.json({ geo: redactedGeoSettings() });
}
