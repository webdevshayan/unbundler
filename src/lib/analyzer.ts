/**
 * Analyzer runner: prefers a worker thread (defense in depth), falls back to
 * running the identical parse-only bundle-core inline if the worker file is
 * unavailable (e.g. dev server before prebuild) or fails to spawn.
 *
 * Guarantees hold in BOTH paths: package code is parsed, never executed.
 * Set UNBUNDLER_DISABLE_WORKER=1 to force the inline path (used by tests).
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { analyzeBundle, type BundleCoreInput, type BundleResult } from "./bundle-core";
import {
  WORKER_TIMEOUT_MS,
  type AnalyzerRequestMessage,
  type AnalyzerResponseMessage,
} from "./analyzer-protocol";

function workerFilePath(): string | null {
  const candidate = path.join(process.cwd(), "worker-dist", "analyzer.worker.mjs");
  return existsSync(candidate) ? candidate : null;
}

function looksLikeBundleResult(value: unknown): value is BundleResult {
  if (!value || typeof value !== "object") return false;
  const result = value as Partial<BundleResult>;
  return (
    typeof result.entryPoint === "string" &&
    !!result.full &&
    typeof result.full.bytes === "number" &&
    typeof result.full.gzipBytes === "number" &&
    Array.isArray(result.exportBundles) &&
    Array.isArray(result.modules)
  );
}

async function runInWorker(input: BundleCoreInput): Promise<BundleResult> {
  const workerPath = workerFilePath();
  if (!workerPath) throw new Error("analyzer worker file not found");
  const worker = new Worker(workerPath);
  worker.unref?.();

  try {
    return await new Promise<BundleResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error("analyzer worker timed out"));
      }, WORKER_TIMEOUT_MS);
      const cleanup = () => {
        clearTimeout(timer);
        worker.terminate().catch(() => {});
      };
      worker.on("message", (message: AnalyzerResponseMessage) => {
        cleanup();
        if (message.kind === "ok" && looksLikeBundleResult(message.result)) {
          resolve(message.result);
        } else {
          reject(new Error(message.kind === "error" ? message.error : "worker returned invalid result"));
        }
      });
      worker.on("error", (error) => {
        cleanup();
        reject(error);
      });
      worker.on("exit", (code) => {
        if (code !== 0) {
          cleanup();
          reject(new Error(`analyzer worker exited with code ${code}`));
        }
      });
      const request: AnalyzerRequestMessage = { kind: "analyze", ...input };
      worker.postMessage(request);
    });
  } catch (error) {
    worker.terminate().catch(() => {});
    throw error;
  }
}

export async function analyzePackageSafe(input: BundleCoreInput): Promise<BundleResult> {
  if (!process.env.UNBUNDLER_DISABLE_WORKER) {
    try {
      return await runInWorker(input);
    } catch (error) {
      // Honest, structural fallback: same parse-only code, inline process.
      console.warn(
        "[unbundler] analyzer worker unavailable (%s); running analysis inline (still parse-only)",
        error instanceof Error ? error.message : String(error),
      );
    }
  }
  return analyzeBundle(input);
}
