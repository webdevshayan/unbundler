import { describe, expect, it } from "vitest";
import { analyzeTinyPkg } from "./helpers/analyze-fixture";
import { buildTreemap } from "@/lib/tree-shake";

describe("tree-shake size math (measured esbuild bundles, offline fixture)", () => {
  it("produces a full bundle with consistent min+gzip byte math", async () => {
    const report = await analyzeTinyPkg();
    const { fullBundleBytes, fullBundleGzipBytes } = report.sizes;
    expect(fullBundleBytes).toBeGreaterThan(10_000); // heavy module dominates
    expect(fullBundleGzipBytes).toBeGreaterThan(0);
    expect(fullBundleGzipBytes).toBeLessThan(fullBundleBytes); // minified JS compresses
    expect(report.meta.engineVersion).toMatch(/^\d+\.\d+\.\d+/);
  });

  it("full bundle is never smaller than any tree-shaken pattern or export", async () => {
    const report = await analyzeTinyPkg();
    for (const item of report.ranking) {
      if (item.status !== "measured") continue;
      expect(
        item.bytes,
        `${item.label} should not exceed the full bundle`,
      ).toBeLessThanOrEqual(report.sizes.fullBundleBytes);
    }
  });

  it("default vs namespace vs named exports differ where they should", async () => {
    const report = await analyzeTinyPkg();
    const byId = (id: string) => report.ranking.find((item) => item.id === id);
    const def = byId("default");
    const ns = byId("namespace");
    const heavy = byId("export:heavy");
    const light = byId("export:light");
    expect(def).toBeDefined();
    expect(ns).toBeDefined();
    expect(heavy).toBeDefined();
    expect(light).toBeDefined();
    // namespace pulls heavy+light; default pulls only the default export (light)
    expect(ns!.bytes).toBeGreaterThan(def!.bytes);
    // individually measured exports separate cleanly
    expect(heavy!.bytes).toBeGreaterThan(light!.bytes);
    // the full bundle keeps everything including interop
    expect(report.sizes.fullBundleBytes).toBeGreaterThan(ns!.bytes);
    // gzip ordering tracks the byte ordering for these sizes
    expect(ns!.gzipBytes).toBeGreaterThan(def!.gzipBytes);
    expect(heavy!.gzipBytes).toBeGreaterThan(light!.gzipBytes);
  });

  it("only bundled modules appear in the treemap (unused.js is absent)", async () => {
    const report = await analyzeTinyPkg();
    expect(report.treemap.name).toBe("tiny-example-pkg");
    expect(report.treemap.children?.length).toBeGreaterThan(0);
    const leaves = (report.treemap.children ?? []).flatMap((group) => group.children ?? []);
    const leafNames = leaves.map((leaf) => leaf.name);
    expect(leafNames).toContain("heavy.js");
    expect(leafNames).toContain("index.js");
    expect(leafNames.some((name) => name.includes("unused"))).toBe(false);
    // weights are positive and consistent with the group totals
    const group = report.treemap.children![0]!;
    const sum = (group.children ?? []).reduce((acc, leaf) => acc + (leaf.size ?? 0), 0);
    expect(group.size).toBe(sum);
    expect(group.size).toBeGreaterThan(0);
  });

  it("buildTreemap groups modules by top-level directory", () => {
    const tree = buildTreemap("pkg", [
      { path: "index.js", bytes: 10 },
      { path: "es/heavy.js", bytes: 700 },
      { path: "es/light.js", bytes: 300 },
      { path: "lib/core.js", bytes: 5 },
    ]);
    expect(tree.children?.map((child) => child.name)).toEqual(["es", "(root)", "lib"]);
    expect(tree.children![0]!.children).toEqual([
      { name: "heavy.js", size: 700 },
      { name: "light.js", size: 300 },
    ]);
  });

  it("ranking is sorted by gzip cost descending and flagged as measured", async () => {
    const report = await analyzeTinyPkg();
    const measured = report.ranking.filter((item) => item.status === "measured");
    expect(measured.length).toBeGreaterThan(3);
    for (let i = 1; i < measured.length; i++) {
      expect(measured[i]!.gzipBytes).toBeLessThanOrEqual(measured[i - 1]!.gzipBytes);
    }
    for (const item of measured) {
      expect(item.measured).toBe(true);
      expect(item.estDownloadMs).toBeGreaterThanOrEqual(0);
    }
  });
});
