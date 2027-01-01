/**
 * Tree-shake report assembly: turns the analyzer's raw bundle measurements
 * into the ReportJson the UI consumes. All sizes here are MEASURED by real
 * esbuild bundles (minified, gzip level 9) — the simulator's totals are
 * additive estimates built from measured per-item sizes, and the report says
 * so honestly.
 */
import type { BundleResult } from "./bundle-core";
import type { ExtractedPackage } from "./npm-registry";
import {
  estDownloadMs,
  type RankingItem,
  type ReportJson,
  type SimulatorItem,
  type TreemapNode,
} from "./report-types";

export interface TreeShakeInput {
  pkgName: string;
  requestedVersion?: string;
  extracted: ExtractedPackage;
  bundle: BundleResult;
  analyzedAt?: Date;
}

const METHODOLOGY_NOTES = [
  "Every size is a real esbuild bundle of an isolated import (minified, gzipped at level 9) — 'measured', not guessed.",
  "Simulator totals are additive: your real bundle may share code between exports, so treat the sum as an upper bound and the largest single item as a floor.",
  "The treemap weights modules by pre-minification source bytes from the esbuild metafile (relative proportions, not exact minified shares).",
  "The package's own runtime dependencies stay external in these bundles, so their bytes are not counted.",
  "Download-time estimates assume a fixed 1 Mbps reference connection; real cost depends on CDN, compression and connection.",
];

export function assembleReport(input: TreeShakeInput): ReportJson {
  const { pkgName, requestedVersion, extracted, bundle } = input;
  const analyzedAt = (input.analyzedAt ?? new Date()).toISOString();

  const fullBytes = bundle.full.bytes;
  const fullGzip = bundle.full.gzipBytes;

  const ranking: RankingItem[] = [];
  const simulator: SimulatorItem[] = [];

  const pushItem = (
    id: string,
    label: string,
    kind: RankingItem["kind"],
    size: { bytes: number; gzipBytes: number } | null,
    note?: string,
  ) => {
    if (!size) return;
    ranking.push({
      id,
      label,
      kind,
      bytes: size.bytes,
      gzipBytes: size.gzipBytes,
      savingsBytes: Math.max(0, fullBytes - size.bytes),
      savingsGzipBytes: Math.max(0, fullGzip - size.gzipBytes),
      estDownloadMs: estDownloadMs(size.gzipBytes),
      measured: true,
      status: "measured",
      ...(note ? { note } : {}),
    });
    simulator.push({
      id,
      label,
      kind,
      contributionBytes: Math.max(0, size.bytes - bundle.base.bytes),
      contributionGzipBytes: Math.max(0, size.gzipBytes - bundle.base.gzipBytes),
      measured: true,
    });
  };

  pushItem("default", `import P from '${pkgName}'`, "default", bundle.patterns.default);
  pushItem("namespace", `import * as P from '${pkgName}'`, "namespace", bundle.patterns.namespace);
  pushItem(
    "side-effect",
    `import '${pkgName}'`,
    "side-effect-only",
    bundle.patterns.sideEffectOnly,
    "Side-effect-only import: what you pay if nothing is used.",
  );

  for (const exportBundle of bundle.exportBundles) {
    if (exportBundle.status === "measured") {
      pushItem(
        `export:${exportBundle.name}`,
        `import { ${exportBundle.name} } from '${pkgName}'`,
        "named-export",
        { bytes: exportBundle.bytes, gzipBytes: exportBundle.gzipBytes },
      );
    } else {
      ranking.push({
        id: `export:${exportBundle.name}`,
        label: `import { ${exportBundle.name} } from '${pkgName}'`,
        kind: "named-export",
        bytes: 0,
        gzipBytes: 0,
        savingsBytes: 0,
        savingsGzipBytes: 0,
        estDownloadMs: 0,
        measured: false,
        status: "unmeasurable",
        note: exportBundle.note ?? "not measurable in isolation",
      });
    }
  }

  ranking.sort((a, b) => b.gzipBytes - a.gzipBytes || b.bytes - a.bytes);

  const notes = [...METHODOLOGY_NOTES];
  if (bundle.exportsTruncated) {
    notes.push(
      `This package exports ${bundle.namedExports.length} names; only the first ${bundle.exportBundles.filter((e) => e.status === "measured").length} were measured individually.`,
    );
  }
  if (bundle.patterns.default === null && bundle.patterns.namespace === null) {
    notes.push("No import pattern could be bundled for this package — see skipped files and rejected entries below.");
  }

  return {
    package: {
      name: pkgName,
      ...(requestedVersion ? { requestedVersion } : {}),
      resolvedVersion: extracted.resolvedVersion,
    },
    sizes: {
      unpackedBytes: extracted.unpackedBytes,
      fileCount: extracted.fileCount,
      fullBundleBytes: fullBytes,
      fullBundleGzipBytes: fullGzip,
      baseBytes: bundle.base.bytes,
      baseGzipBytes: bundle.base.gzipBytes,
      externalDependencies: bundle.externalDependencies,
      entryPoint: bundle.entryPoint,
      packageFormat: bundle.packageFormat,
    },
    treemap: buildTreemap(pkgName, bundle.modules),
    ranking,
    simulator,
    namedExports: bundle.namedExports,
    meta: {
      analyzedAt,
      engine: "esbuild",
      engineVersion: bundle.engineVersion,
      notes,
      skippedFiles: extracted.skipped,
      rejectedEntries: extracted.rejected,
    },
  };
}

/**
 * Group module weights into a three-level tree for the d3-hierarchy treemap:
 * root -> top-level directory -> module files.
 */
export function buildTreemap(pkgName: string, modules: { path: string; bytes: number }[]): TreemapNode {
  const groups = new Map<string, Map<string, number>>();
  for (const module of modules) {
    const slash = module.path.indexOf("/");
    const group = slash === -1 ? "(root)" : module.path.slice(0, slash);
    const file = slash === -1 ? module.path : module.path.slice(slash + 1);
    const files = groups.get(group) ?? new Map<string, number>();
    files.set(file, (files.get(file) ?? 0) + module.bytes);
    groups.set(group, files);
  }
  const children: TreemapNode[] = [...groups.entries()]
    .map(([group, files]) => {
      const fileNodes: TreemapNode[] = [...files.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([file, size]) => ({ name: file, size }));
      const total = fileNodes.reduce((sum, node) => sum + (node.size ?? 0), 0);
      return { name: group, size: total, children: fileNodes };
    })
    .sort((a, b) => (b.size ?? 0) - (a.size ?? 0));
  return { name: pkgName, children };
}
