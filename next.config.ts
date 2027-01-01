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
};

export default nextConfig;
