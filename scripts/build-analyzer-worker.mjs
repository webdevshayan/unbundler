// Compiles src/lib/analyzer-worker.ts to a self-contained plain-JS worker at
// worker-dist/analyzer.worker.mjs (esbuild stays external: the worker imports
// it from node_modules at runtime). Run automatically by `prebuild`.
import { build } from "esbuild";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

mkdirSync(path.join(root, "worker-dist"), { recursive: true });

await build({
  entryPoints: [path.join(root, "src/lib/analyzer-worker.ts")],
  outfile: path.join(root, "worker-dist/analyzer.worker.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  // esbuild itself must stay external — it resolves from node_modules at
  // runtime and manages its own child process.
  external: ["esbuild"],
  sourcemap: false,
  logLevel: "info",
});

console.log("built worker-dist/analyzer.worker.mjs");
