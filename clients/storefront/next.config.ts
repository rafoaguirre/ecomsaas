import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  images: {
    // Only optimize bundled assets. Approved remote images load in the browser.
    remotePatterns: [],
    localPatterns: [{ pathname: '/catalog/*.webp', search: '' }],
  },
};

export default nextConfig;
