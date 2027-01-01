import type { BundleCoreInput, BundleResult } from "./bundle-core";

export interface AnalyzerRequestMessage extends BundleCoreInput {
  kind: "analyze";
}

export type AnalyzerResponseMessage =
  | { kind: "ok"; result: BundleResult }
  | { kind: "error"; error: string };

export const WORKER_TIMEOUT_MS = 45_000;
