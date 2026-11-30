import type { NextConfig } from 'next';

// Browser security headers, sent with every response.
// script-src and style-src keep 'unsafe-inline': the framework writes small
// inline scripts and styles into each page. Everything else is limited to the
// dashboard itself, plus the one web font the stylesheet loads.
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join('; ');

const SECURITY_HEADERS = [
  { key: 'Content-Security-Policy', value: CONTENT_SECURITY_POLICY },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=()' },
];

const nextConfig: NextConfig = {
  async headers() {
    return [
      { source: '/:path*', headers: SECURITY_HEADERS },
      // API answers carry account and user data: never keep them in a cache.
      // (The live event stream sets its own header and is left alone.)
      { source: '/api/:path((?!events$).*)', headers: [{ key: 'Cache-Control', value: 'no-store' }] },
      // Only over HTTPS (a reverse proxy in front says so): tell the browser to
      // stay on HTTPS. Never sent on a plain-HTTP install.
      {
        source: '/:path*',
        has: [{ type: 'header', key: 'x-forwarded-proto', value: 'https' }],
        headers: [{ key: 'Strict-Transport-Security', value: 'max-age=31536000' }],
      },
    ];
  },
  serverExternalPackages: ['better-sqlite3'],
  output: 'standalone',
  // The dashboard only shows its own bundled logos. Serve them as plain files
  // and keep the image optimisation service off: it is reachable before login
  // and is not needed here.
  images: { unoptimized: true },
  poweredByHeader: false,
  basePath: '/v3',
  assetPrefix: '/v3',
  allowedDevOrigins: ['127.0.0.1', 'localhost'],
  generateBuildId: () => `build-${Date.now()}`,
  env: {
    NEXT_PUBLIC_BASE_PATH: '/v3',
  },
};

export default nextConfig;
