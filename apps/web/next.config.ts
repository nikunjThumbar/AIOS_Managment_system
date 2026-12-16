import type { NextConfig } from "next";

const API_URL = process.env.API_URL ?? "http://localhost:4000";

const nextConfig: NextConfig = {
  // Local models can take minutes to answer; the default 30s proxy timeout is too short.
  experimental: { proxyTimeout: 300_000 },
  turbopack: {
    rules: { "*.css": { loaders: ["@tailwindcss/turbopack"] } },
  },
  // Browser calls /api/* on the web origin; Next forwards them to the NestJS API (keeps auth cookies same-origin).
  rewrites() {
    return [{ source: "/api/:path*", destination: `${API_URL}/api/:path*` }];
  },
};

export default nextConfig;
