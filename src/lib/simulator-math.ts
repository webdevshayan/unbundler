/**
 * Client-side simulator math (pure, no Node APIs — safe in the browser).
 * The simulator totals are ADDITIVE: base + sum of each selected item's
 * measured contribution. Toggling an item off subtracts exactly its measured
 * bytes; all-off leaves the minimal base.
 */
import type { ReportJson, SimulatorItem } from "./report-types";

export interface SimulatorTotals {
  bytes: number;
  gzipBytes: number;
  /** full bundle minus current selection */
  savedBytes: number;
  savedGzipBytes: number;
  /** download-time estimate at the fixed 1 Mbps reference (ms) */
  estDownloadMs: number;
  selectedCount: number;
}

export function simulatorItems(report: ReportJson): SimulatorItem[] {
  return report.simulator;
}

export function computeTotals(
  report: ReportJson,
  selected: ReadonlySet<string>,
): SimulatorTotals {
  let bytes = report.sizes.baseBytes;
  let gzipBytes = report.sizes.baseGzipBytes;
  let selectedCount = 0;
  for (const item of report.simulator) {
    if (!selected.has(item.id)) continue;
    selectedCount += 1;
    bytes += item.contributionBytes;
    gzipBytes += item.contributionGzipBytes;
  }
  return {
    bytes,
    gzipBytes,
    savedBytes: Math.max(0, report.sizes.fullBundleBytes - bytes),
    savedGzipBytes: Math.max(0, report.sizes.fullBundleGzipBytes - gzipBytes),
    estDownloadMs: Math.round((gzipBytes / 125) * 10) / 10,
    selectedCount,
  };
}

/** Toggling `id` off must subtract exactly its measured contribution. */
export function deltaWhenRemoved(report: ReportJson, id: string): { bytes: number; gzipBytes: number } {
  const item = report.simulator.find((i) => i.id === id);
  return { bytes: item?.contributionBytes ?? 0, gzipBytes: item?.contributionGzipBytes ?? 0 };
}

export function defaultSelection(report: ReportJson): Set<string> {
  // Start with everything on — "what if I imported everything" is the natural
  // starting point, and users un-check what they don't need.
  return new Set(report.simulator.map((item) => item.id));
}
