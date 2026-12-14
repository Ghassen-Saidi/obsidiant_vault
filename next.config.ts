import type { NextConfig } from "next";

// Security headers for every route. frame-ancestors 'none' blocks clickjacking of the
// OAuth consent page, where the "Approve vault access" button grants agent access.
const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  images: { remotePatterns: [] },
  // pdf-parse 1.1.1 relies on Node's module-parent semantics; keep it out of Next's server bundle.
  serverExternalPackages: ["pdf-parse"],
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
