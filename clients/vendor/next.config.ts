import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // One 4 MiB image plus server action metadata and the product fields.
  experimental: { serverActions: { bodySizeLimit: '5mb' } },
};

export default nextConfig;
