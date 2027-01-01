/**
 * Worker-thread entry point for the analyzer (defense in depth).
 *
 * The file is compiled to plain-JS at build time (scripts/build-analyzer-worker.mjs
 * -> worker-dist/analyzer.worker.mjs) because Node workers need real JS on disk.
 * Inside the worker, the SAME bundle-core code runs as the inline fallback —
 * parse-only esbuild bundling, no execution of package code, no network code,
 * no child-process code of our own.
 *
 * Note (honesty): node:worker_threads cannot technically revoke network access
 * from a worker. The guarantee here is structural: this code path contains zero
 * network calls, and it never evaluates package code — it only parses text.
 * All registry traffic happens in the main pipeline, before extraction.
 */
import { parentPort } from "node:worker_threads";
import type { AnalyzerRequestMessage, AnalyzerResponseMessage } from "./analyzer-protocol";
import { analyzeBundle } from "./bundle-core";

parentPort?.on("message", async (message: AnalyzerRequestMessage) => {
  const response: AnalyzerResponseMessage = await (async () => {
    try {
      if (!message || message.kind !== "analyze") {
        throw new Error("bad worker message");
      }
      const result = await analyzeBundle({
        pkgName: message.pkgName,
        pkgJson: message.pkgJson,
        files: message.files,
      });
      return { kind: "ok", result } as AnalyzerResponseMessage;
    } catch (error) {
      return { kind: "error", error: error instanceof Error ? error.message : String(error) } as AnalyzerResponseMessage;
    }
  })();
  parentPort?.postMessage(response);
});
