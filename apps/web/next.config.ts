import type { NextConfig } from 'next';
import path from 'node:path';

const config: NextConfig = {
  ...(process.env.CURE_STANDALONE_BUILD === '1'
    ? {
        output: 'standalone',
        outputFileTracingRoot: path.resolve(__dirname, '../..'),
      }
    : {}),
  poweredByHeader: false,
  experimental: {
    memoryBasedWorkersCount: true,
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          {
            key: 'Permissions-Policy',
            value: 'camera=(self), microphone=(self), geolocation=()',
          },
        ],
      },
    ];
  },
};

export default config;
