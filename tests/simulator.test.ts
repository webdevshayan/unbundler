import { describe, expect, it } from "vitest";
import { analyzeTinyPkg } from "./helpers/analyze-fixture";
import { computeTotals, defaultSelection, deltaWhenRemoved } from "@/lib/simulator-math";
import type { ReportJson } from "@/lib/report-types";

/** Deterministic synthetic report — math must hold without any esbuild run. */
function syntheticReport(): ReportJson {
  return {
    package: { name: "synthetic", resolvedVersion: "0.0.1" },
    sizes: {
      unpackedBytes: 1000,
      fileCount: 3,
      fullBundleBytes: 1000,
      fullBundleGzipBytes: 500,
      baseBytes: 0,
      baseGzipBytes: 0,
      externalDependencies: [],
      entryPoint: "index.js",
      packageFormat: "esm",
    },
    treemap: { name: "synthetic", children: [{ name: "(root)", size: 1000 }] },
    ranking: [],
    simulator: [
      { id: "a", label: "import a", kind: "default", contributionBytes: 100, contributionGzipBytes: 60, measured: true },
      { id: "b", label: "import b", kind: "named-export", contributionBytes: 200, contributionGzipBytes: 120, measured: true },
      { id: "c", label: "import c", kind: "named-export", contributionBytes: 700, contributionGzipBytes: 320, measured: true },
    ],
    namedExports: ["a", "b", "c"],
    meta: { analyzedAt: "2027-01-01T00:00:00.000Z", engine: "esbuild", engineVersion: "0.0.0-test", notes: [], skippedFiles: [], rejectedEntries: [] },
  };
}

describe("simulator math (client-side, additive model)", () => {
  it("toggles subtract exactly the item's measured contribution", () => {
    const report = syntheticReport();
    const all = computeTotals(report, defaultSelection(report));
    expect(all.bytes).toBe(1000);
    expect(all.gzipBytes).toBe(500);

    const withoutB = new Set(defaultSelection(report));
    withoutB.delete("b");
    const totalsWithoutB = computeTotals(report, withoutB);
    const delta = deltaWhenRemoved(report, "b");
    expect(all.bytes - totalsWithoutB.bytes).toBe(delta.bytes);
    expect(all.bytes - totalsWithoutB.bytes).toBe(200);
    expect(all.gzipBytes - totalsWithoutB.gzipBytes).toBe(120);
    expect(totalsWithoutB.bytes).toBe(800);
  });

  it("all-off leaves the minimal base (empty-bundle floor)", () => {
    const report = syntheticReport();
    const totals = computeTotals(report, new Set());
    expect(totals.bytes).toBe(report.sizes.baseBytes);
    expect(totals.gzipBytes).toBe(report.sizes.baseGzipBytes);
    expect(totals.selectedCount).toBe(0);
    // savings vs full = the whole bundle
    expect(totals.savedGzipBytes).toBe(500);
  });

  it("re-adding a subtracted item restores the exact previous total", () => {
    const report = syntheticReport();
    const all = computeTotals(report, defaultSelection(report));
    const withoutC = new Set(defaultSelection(report));
    withoutC.delete("c");
    const backOn = new Set(withoutC);
    backOn.add("c");
    expect(computeTotals(report, backOn).bytes).toBe(all.bytes);
    expect(computeTotals(report, backOn).gzipBytes).toBe(all.gzipBytes);
  });

  it("holds against a REAL measured report from the pipeline fixture", async () => {
    const report = await analyzeTinyPkg();
    expect(report.simulator.length).toBeGreaterThan(2);

    const all = computeTotals(report, defaultSelection(report));
    // additive model: base + sum of contributions
    const sumContrib = report.simulator.reduce(
      (acc, item) => ({
        bytes: acc.bytes + item.contributionBytes,
        gzip: acc.gzip + item.contributionGzipBytes,
      }),
      { bytes: 0, gzip: 0 },
    );
    expect(all.bytes).toBe(report.sizes.baseBytes + sumContrib.bytes);
    expect(all.gzipBytes).toBe(report.sizes.baseGzipBytes + sumContrib.gzip);

    // every single toggle removes exactly its measured contribution
    for (const item of report.simulator) {
      const without = new Set(defaultSelection(report));
      without.delete(item.id);
      const withoutTotals = computeTotals(report, without);
      expect(all.bytes - withoutTotals.bytes).toBe(item.contributionBytes);
      expect(all.gzipBytes - withoutTotals.gzipBytes).toBe(item.contributionGzipBytes);
    }
  });
});
