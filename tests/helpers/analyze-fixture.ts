/**
 * Runs the real pipeline once against the tiny-pkg fixture (offline) and
 * caches the report for reuse across test suites.
 */
import { NpmRegistryClient } from "@/lib/npm-registry";
import { analyzePackage } from "@/lib/pipeline";
import { tinyPkgFixture, stubRegistryFetch } from "./stub-registry";
import type { ReportJson } from "@/lib/report-types";

let cached: Promise<ReportJson> | null = null;

export function analyzeTinyPkg(): Promise<ReportJson> {
  if (!cached) {
    const { fetchImpl } = stubRegistryFetch({ "tiny-example-pkg": tinyPkgFixture() });
    cached = analyzePackage(
      { packageName: "tiny-example-pkg" },
      { registry: new NpmRegistryClient({ fetchImpl }) },
    );
  }
  return cached;
}
