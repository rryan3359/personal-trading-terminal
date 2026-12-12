import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  // Inline the deployed commit into the client bundle so the
  // stale-JS guard (lib/build-version.ts) can compare it with
  // /api/version after a home-screen resume. 'dev' locally.
  env: {
    NEXT_PUBLIC_BUILD_VERSION: process.env.VERCEL_GIT_COMMIT_SHA ?? 'dev',
  },
  cacheComponents: true,
  partialPrefetching: true,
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
