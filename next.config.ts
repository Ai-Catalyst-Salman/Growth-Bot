import type { NextConfig } from "next";
import { securityHeaders } from "./src/lib/security-headers";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  // Hide the Next.js "N" dev badge (it overlapped the sidebar's sign-out). Build/runtime errors still show.
  devIndicators: false,
  experimental: {
    // proxy.ts buffers request bodies; the default 10 MB would truncate 25 MB voice-note uploads.
    proxyClientMaxBodySize: "26mb",
  },
  partialPrefetching: true,
  // Never ship source maps to the browser (DevTools → Sources shows only built chunks).
  productionBrowserSourceMaps: false,
  // Don't advertise the framework.
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders({ dev: process.env.NODE_ENV !== "production", supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL }),
      },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
