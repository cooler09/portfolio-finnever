/** @type {import('next').NextConfig} */
const nextConfig = {
  // Consume the shared TS package directly (no build step).
  transpilePackages: ['@finnever/types'],
  images: {
    remotePatterns: [
      { protocol: 'https', hostname: 'picsum.photos' },
      { protocol: 'https', hostname: 'i.pravatar.cc' },
    ],
  },
};

export default nextConfig;
