import type { NextConfig } from "next";

// Cache Components is left off on purpose: every page here shows private,
// per-user data, so it is always rendered on request (simpler and safer).
const nextConfig: NextConfig = {
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  poweredByHeader: false,
  // Receipt photos are shrunk on the phone first (about 0.5 MB). Signed contracts can be up to 10 MB.
  experimental: { serverActions: { bodySizeLimit: "12mb" } },
};

export default nextConfig;
