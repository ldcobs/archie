import { NextRequest, NextResponse } from 'next/server';

const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH ?? '/v3';
const SESSION_COOKIE = 'archie_session';

// Auth paths that don't require a session cookie
const AUTH_PATHS = new Set(['/login', '/setup']);

// Public API paths — no cookie needed
function isPublicApi(pathname: string) {
  return pathname.startsWith('/api/auth/') ||
    /^\/api\/sub\/[^/]+$/.test(pathname) ||
    /^\/api\/wg-config\/[^/]+$/.test(pathname) ||
    /^\/api\/invite\/page\/[^/]+$/.test(pathname) ||
    /^\/api\/invite\/qr\/[^/]+$/.test(pathname) ||
    /^\/api\/invite\/redeem$/.test(pathname) ||
    // Driven by the main server with its own token, never by a browser session.
    /^\/api\/node\/[a-z]+$/.test(pathname);
}

// Public end-user pages — reachable without an admin session
function isPublicPage(pathname: string) {
  return /^\/invite\/[^/]+$/.test(pathname) ||
    /^\/join\/[^/]+$/.test(pathname);
}

function stripBase(pathname: string) {
  if (BASE_PATH && pathname.startsWith(BASE_PATH)) {
    return pathname.slice(BASE_PATH.length) || '/';
  }
  return pathname;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function hostName(value: string | null): string {
  if (!value) return '';
  try {
    return new URL(value.includes('://') ? value : `http://${value}`).hostname.toLowerCase();
  } catch {
    return '';
  }
}

// A request that changes something must come from the dashboard's own pages.
// Browsers say where a request comes from (Origin, or Sec-Fetch-Site); when
// that is another site, refuse. Tools that are not browsers send neither
// header and are not affected — they cannot ride on someone's session anyway.
// Only the host name is compared: a reverse proxy in front may drop the port.
function isCrossSiteWrite(req: NextRequest): boolean {
  if (SAFE_METHODS.has(req.method)) return false;
  const origin = req.headers.get('origin');
  if (origin) {
    const from = hostName(origin);
    const own = [req.headers.get('host'), req.headers.get('x-forwarded-host')]
      .map(hostName).filter(Boolean);
    return !from || !own.includes(from);
  }
  return req.headers.get('sec-fetch-site') === 'cross-site';
}

export function middleware(req: NextRequest) {
  const path = stripBase(req.nextUrl.pathname);

  if (path.startsWith('/api/') && isCrossSiteWrite(req)) {
    return NextResponse.json({ error: 'Cross-site request refused' }, { status: 403 });
  }

  // The image optimisation service is not used (see next.config.ts). Refuse it
  // outright, whatever the configuration says, before the static-asset rule.
  if (path === '/_next/image' || path.startsWith('/_next/image/')) {
    return new NextResponse(null, { status: 404 });
  }

  // Static assets — always pass
  if (path.startsWith('/_next') || path === '/favicon.ico') {
    return NextResponse.next();
  }

  // Public API — always pass
  if (isPublicApi(path)) return NextResponse.next();

  // Public end-user pages (invite / join) — always pass
  if (isPublicPage(path)) return NextResponse.next();

  const hasCookie = !!req.cookies.get(SESSION_COOKIE)?.value;

  // Auth pages — always serve; the login page's useEffect redirects if already authenticated
  if (AUTH_PATHS.has(path)) {
    return NextResponse.next();
  }

  // Protected pages/APIs: redirect or 401 if no cookie
  if (!hasCookie) {
    if (path.startsWith('/api/')) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const url = req.nextUrl.clone();
    url.pathname = '/login';
    return NextResponse.redirect(url);
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    '/((?!_next/static|favicon\\.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|woff|woff2)$).*)',
  ],
};
