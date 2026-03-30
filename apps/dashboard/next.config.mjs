/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  typedRoutes: true,
  transpilePackages: ['@broker/contracts', '@broker/shared'],
}

export default nextConfig
