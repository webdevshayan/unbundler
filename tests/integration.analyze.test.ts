/**
 * End-to-end integration: fixture registry -> pipeline -> stored analyses row
 * -> share slug resolvable. Runs fully offline (registry client stubbed with
 * the checked-in fixture tgz).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { analyses, shares } from "@/db/schema";
import { NpmRegistryClient } from "@/lib/npm-registry";
import { analyzeAndStore, getReportBySlug, getRecentAnalyses } from "@/lib/pipeline";
import { createTestDb, type TestDbHandle } from "./helpers/db";
import { stubRegistryFetch, tinyPkgFixture } from "./helpers/stub-registry";

let handle: TestDbHandle;
let registry: NpmRegistryClient;

beforeAll(async () => {
  handle = await createTestDb();
  const { fetchImpl } = stubRegistryFetch({ "tiny-example-pkg": tinyPkgFixture() });
  registry = new NpmRegistryClient({ fetchImpl });
});

afterAll(() => {
  handle?.destroy();
});

describe("end-to-end analyze -> store -> share", () => {
  it("produces a complete report JSON shape and stores it with a resolvable slug", async () => {
    const { slug, analysisId, report } = await analyzeAndStore(
      { packageName: "tiny-example-pkg", versionRange: "1.4.2" },
      { registry, db: handle.db, now: () => new Date("2027-01-01T12:00:00Z") },
    );

    // report shape
    expect(report.package.name).toBe("tiny-example-pkg");
    expect(report.package.resolvedVersion).toBe("1.4.2");
    expect(report.package.requestedVersion).toBe("1.4.2");
    expect(report.sizes.fullBundleBytes).toBeGreaterThan(0);
    expect(report.sizes.fullBundleGzipBytes).toBeGreaterThan(0);
    expect(report.sizes.unpackedBytes).toBeGreaterThan(0);
    expect(report.sizes.fileCount).toBeGreaterThan(0);
    expect(report.sizes.entryPoint).toBe("index.js");
    expect(report.meta.analyzedAt).toBe("2027-01-01T12:00:00.000Z");
    expect(report.meta.engine).toBe("esbuild");
    expect(report.meta.notes.length).toBeGreaterThan(0);

    // treemap nodes
    expect(report.treemap.name).toBe("tiny-example-pkg");
    expect((report.treemap.children ?? []).length).toBeGreaterThan(0);
    expect((report.treemap.children ?? []).every((group) => (group.size ?? 0) > 0)).toBe(true);

    // ranking + simulator
    expect(report.ranking.length).toBeGreaterThan(3);
    expect(report.simulator.length).toBe(report.ranking.filter((r) => r.status === "measured").length);
    expect(report.namedExports).toEqual(expect.arrayContaining(["heavy", "light"]));

    // dependency stayed external (it was never on disk)
    expect(report.sizes.externalDependencies).toContain("tiny-dep");

    // stored row
    const storedRows = await handle.db.select().from(analyses).where(eq(analyses.id, analysisId));
    expect(storedRows.length).toBe(1);
    const stored = storedRows[0]!;
    expect(stored.packageName).toBe("tiny-example-pkg");
    expect(stored.version).toBe("1.4.2");
    expect(JSON.parse(stored.resultJson)).toMatchObject({
      package: { name: "tiny-example-pkg", resolvedVersion: "1.4.2" },
    });

    // share row + slug resolvable through the same lookup the API uses
    expect(slug).toMatch(/^[0-9a-f]{12}$/);
    const shareRows = await handle.db.select().from(shares).where(eq(shares.slug, slug));
    expect(shareRows.length).toBe(1);
    expect(shareRows[0]!.analysisId).toBe(analysisId);

    const resolved = await getReportBySlug(handle.db, slug);
    expect(resolved).not.toBeNull();
    expect(resolved!.report.package.name).toBe("tiny-example-pkg");
    expect(resolved!.report.sizes.fullBundleBytes).toBe(report.sizes.fullBundleBytes);
  });

  it("rejects invalid slugs and unknown slugs honestly", async () => {
    expect(await getReportBySlug(handle.db, "not-a-slug")).toBeNull();
    expect(await getReportBySlug(handle.db, "deadbeefdead")).toBeNull();
    expect(await getReportBySlug(handle.db, "../../../etc/passwd")).toBeNull();
  });

  it("recent-analyses rail reflects stored analyses", async () => {
    const recent = await getRecentAnalyses(handle.db, 8);
    expect(recent.length).toBeGreaterThan(0);
    expect(recent[0]!.packageName).toBe("tiny-example-pkg");
    expect(recent[0]!.slug).toMatch(/^[0-9a-f]{12}$/);
  });

  it("same package re-analyzed gets a fresh slug (analyses are append-only)", async () => {
    const first = await analyzeAndStore({ packageName: "tiny-example-pkg" }, { registry, db: handle.db });
    const second = await analyzeAndStore({ packageName: "tiny-example-pkg" }, { registry, db: handle.db });
    expect(second.slug).not.toBe(first.slug);
    expect(await getReportBySlug(handle.db, first.slug)).not.toBeNull();
    expect(await getReportBySlug(handle.db, second.slug)).not.toBeNull();
  });
});
