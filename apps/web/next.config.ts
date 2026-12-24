import type { NextConfig } from "next";

// 127.0.0.1, not "localhost": the API listens on this computer only, and localhost can resolve to IPv6 first.
const API_URL = process.env.API_URL ?? "http://127.0.0.1:4000";

const nextConfig: NextConfig = {
  // Slow models and multi-step research can take minutes; the default 30s proxy timeout is too short.
  experimental: { proxyTimeout: 660_000 },
  turbopack: {
    rules: { "*.css": { loaders: ["@tailwindcss/turbopack"] } },
  },
  // Security headers apply to the real (production) site only; they are not needed while developing.
  headers() {
    if (process.env.NODE_ENV !== "production") return [];
    return [{
      source: "/:path*",
      headers: [
        { key: "X-Frame-Options", value: "DENY" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
      ],
    }];
  },
  // Browser calls /api/* on the web origin; Next forwards them to the NestJS API (keeps auth cookies same-origin).
  rewrites() {
    return [{ source: "/api/:path*", destination: `${API_URL}/api/:path*` }];
  },
};

export default nextConfig;
