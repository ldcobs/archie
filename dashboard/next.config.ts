import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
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
