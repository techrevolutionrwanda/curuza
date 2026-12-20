import fs from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";

const workspaceRoot = fs.existsSync(path.resolve(process.cwd(), "..", "node_modules"))
  ? path.resolve(process.cwd(), "..")
  : process.cwd();

/**
 * Absolute URL of the Express backend. Server-side fetches and the `/api`
 * rewrite use it. `NEXT_PUBLIC_API_URL` is kept as a fallback so existing
 * deployments keep working.
 */
const externalBackendUrl = (
  process.env.API_URL ||
  process.env.NEXT_PUBLIC_API_URL ||
  ""
).replace(/\/$/, "");

const nextConfig: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  /* config options here */
  async rewrites() {
    // When a real backend is configured, send API traffic there (MongoDB-backed
    // auth/data). Keep /api/ai/* local because document scan runs on the Next.js
    // server and needs GEMINI_API_KEY. beforeFiles ensures these rewrites win
    // over the local mock /api route files used for standalone/offline mode.
    if (!externalBackendUrl) return [];
    return {
      beforeFiles: [
        {
          source: "/api/:path((?!ai(?:/|$)).*)",
          destination: `${externalBackendUrl}/api/:path*`,
        },
      ],
    };
  },
  redirects: async () => [
    // The login page now lives at the root URL.
    { source: "/login", destination: "/", permanent: false },
  ],
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          {
            key: "Referrer-Policy",
            value: "strict-origin-when-cross-origin",
          },
          {
            key: "Permissions-Policy",
            value: "camera=(self), microphone=(self), geolocation=()",
          },
        ],
      },
    ];
  },
  experimental: {
    agentFeedback: true,
  },
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    root: workspaceRoot,
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
