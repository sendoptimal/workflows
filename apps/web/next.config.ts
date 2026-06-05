import type { NextConfig } from 'next';
import path from 'node:path';

const API_ORIGIN = process.env.NEXT_PUBLIC_API_ORIGIN ?? 'http://localhost:4000';

const config: NextConfig = {
  reactStrictMode: true,
  typedRoutes: true,
  transpilePackages: ['@ncb/ui', '@ncb/shared', '@ncb/auth'],
  turbopack: {
    root: path.join(import.meta.dirname, '..', '..'),
  },
  async rewrites() {
    return [
      { source: '/api/:path*', destination: `${API_ORIGIN}/api/:path*` },
      { source: '/hooks/:path*', destination: `${API_ORIGIN}/hooks/:path*` },
    ];
  },
};

export default config;
