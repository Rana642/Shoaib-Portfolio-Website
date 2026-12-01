import type { NextConfig } from "next";

// SITE_EXPORT=1 (scripts/build-site.mjs): the public website as static files for
// Cloudflare. Redirects, rewrites and security headers then live in cloudflare/.
const siteExport = process.env.SITE_EXPORT === "1";

const nextConfig: NextConfig = siteExport
  ? {
      output: "export",
      transpilePackages: ["@sanity/sdk-react"],
      images: { unoptimized: true },
      // The full app is type-checked by the normal build; here the dashboard
      // files that import removed API routes would fail the check for nothing.
      typescript: { ignoreBuildErrors: true },
    }
  : {
  // @sanity/sdk-react ships an untranspiled-JSX dist file; run it through
  // Next's own compiler instead of treating it as pre-built.
  transpilePackages: ["@sanity/sdk-react"],
  // sharp ships native bindings — keep it external rather than bundled, per
  // Next's own guidance for native-dependency packages used in Route
  // Handlers (app/api/social/tiktok-media, converting images to JPEG for TikTok).
  serverExternalPackages: ["sharp"],
  async redirects() {
    return [
      {
        source: "/cv",
        destination: "/shoaib-nabi-noor",
        permanent: true,
      },
    ];
  },
  async rewrites() {
    return [
      // Browsers/crawlers request /favicon.ico directly regardless of the
      // <link rel="icon"> tags app/icon.tsx generates — serve it there too.
      { source: "/favicon.ico", destination: "/icon" },
    ];
  },
};

export default nextConfig;
