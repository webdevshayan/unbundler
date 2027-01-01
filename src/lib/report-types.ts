/**
 * Report JSON shape shared between the analysis pipeline (server), the API,
 * and client components. A report is a plain JSON value — it is stored in the
 * analyses.result_json column and consumed directly by the UI.
 */

export interface SizeInfo {
  /** minified bytes */
  bytes: number;
  /** gzip (level 9) of the minified output */
  gzipBytes: number;
}

export interface TreemapNode {
  name: string;
  /** weight (pre-minification source bytes from the esbuild metafile) */
  size?: number;
  children?: TreemapNode[];
}

export type RankingKind =
  | "default"
  | "namespace"
  | "named-export"
  | "side-effect-only"
  | "full-bundle";

export interface RankingItem {
  id: string;
  label: string;
  kind: RankingKind;
  /** minified bytes of the bundle containing exactly this import */
  bytes: number;
  gzipBytes: number;
  /** full bundle minus this bundle: what you save by NOT importing it */
  savingsBytes: number;
  savingsGzipBytes: number;
  /** download-time estimate for the gzip bytes at 1 Mbps */
  estDownloadMs: number;
  /** true: measured by a real esbuild bundle; never false today, kept for honesty */
  measured: boolean;
  /** unavailable exports report why instead of a made-up number */
  status: "measured" | "unmeasurable";
  note?: string;
}

export interface SimulatorItem {
  id: string;
  label: string;
  kind: RankingKind;
  /** additive contribution = this item's bundle bytes minus the empty base */
  contributionBytes: number;
  contributionGzipBytes: number;
  measured: boolean;
}

export interface ReportJson {
  package: {
    name: string;
    requestedVersion?: string;
    resolvedVersion: string;
  };
  sizes: {
    /** byte size of every file in the published tarball */
    unpackedBytes: number;
    fileCount: number;
    fullBundleBytes: number;
    fullBundleGzipBytes: number;
    /** empty-entry floor for the simulator's additive model */
    baseBytes: number;
    baseGzipBytes: number;
    /** packages bundled as externals (the pkg's own runtime deps) */
    externalDependencies: string[];
    entryPoint: string;
    packageFormat: "esm" | "cjs" | "unknown";
  };
  treemap: TreemapNode;
  ranking: RankingItem[];
  simulator: SimulatorItem[];
  namedExports: string[];
  meta: {
    analyzedAt: string;
    engine: "esbuild";
    engineVersion: string;
    /** honest-methodology notes surfaced on the report page */
    notes: string[];
    skippedFiles: { path: string; reason: string }[];
    rejectedEntries: { path: string; reason: string }[];
  };
}

/** bytes -> milliseconds at a fixed 1 Mbps reference connection (125,000 B/s) */
export const REFERENCE_BYTES_PER_MS = 125; // 125 bytes per ms = 1 Mbps

export function estDownloadMs(gzipBytes: number): number {
  return Math.round((gzipBytes / REFERENCE_BYTES_PER_MS) * 10) / 10;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes)) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
