import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // forked processes keep worker_threads + esbuild service processes well-behaved
    pool: "forks",
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
