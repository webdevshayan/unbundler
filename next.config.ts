import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Keep native-process packages out of the server bundle so their binaries resolve.
  serverExternalPackages: ["@libsql/client", "esbuild"],
  // The analyzer worker is spawned at runtime from the filesystem, so make sure it
  // is traced into serverless output for the route that uses it.
  outputFileTracingIncludes: {
    "/api/analyze": ["./worker-dist/analyzer.worker.mjs"],
  },
  // Security-headers audit (2027-01): the live site served no CSP, no
  // Permissions-Policy and no X-Content-Type-Options. The policy is built
  // from what the app actually loads: all scripts/CSS are same-origin /_next
  // chunks; the App Router streams RSC flight data through INLINE <script>
  // tags, so script-src needs 'unsafe-inline' (upgrade path: per-request
  // nonces via middleware, then drop it); blob: in img-src covers the
  // client-side report PNG (URL.createObjectURL in report-card-canvas.ts);
  // every client fetch is same-origin /api/*.
  async headers() {
    // `/:path*` matches "/" as well (path-to-regexp zero-or-more segments).
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'; object-src 'none'" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          { key: "X-Content-Type-Options", value: "nosniff" },
        ],
      },
    ];
  },
};

export default nextConfig;
