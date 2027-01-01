/**
 * Analysis pipeline: validate -> resolve -> download+extract -> analyze
 * (parse-only) -> assemble report -> store analysis + share slug.
 *
 * All side-effecting dependencies (registry client, db, clock, id generator)
 * are injectable so tests run fully offline with fixture tarballs.
 */
import { randomBytes } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import type { UnbundlerDb } from "@/db";
import { analyses, shares } from "@/db/schema";
import { NpmRegistryClient, type ExtractedPackage } from "./npm-registry";
import { analyzePackageSafe } from "./analyzer";
import { assembleReport } from "./tree-shake";
import type { ReportJson } from "./report-types";

export interface AnalyzeTarget {
  packageName: string;
  versionRange?: string;
}

export interface AnalyzePipelineDeps {
  registry?: NpmRegistryClient;
  db?: UnbundlerDb;
  makeSlug?: () => string;
  now?: () => Date;
}

export interface StoredAnalysis {
  slug: string;
  analysisId: number;
  report: ReportJson;
}

export class PipelineError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "PipelineError";
    this.status = status;
  }
}

export function defaultMakeSlug(): string {
  // 12 hex chars, crypto-random. Contains no internal ids or paths.
  return randomBytes(6).toString("hex");
}

export async function analyzePackage(
  target: AnalyzeTarget,
  deps: AnalyzePipelineDeps = {},
): Promise<ReportJson> {
  const registry = deps.registry ?? new NpmRegistryClient();
  const extracted: ExtractedPackage = await registry.downloadAndExtract(
    target.packageName,
    target.versionRange,
  );
  const bundle = await analyzePackageSafe({
    pkgName: target.packageName,
    pkgJson: extracted.packageJson,
    files: extracted.files,
  });
  return assembleReport({
    pkgName: target.packageName,
    requestedVersion: target.versionRange,
    extracted,
    bundle,
    analyzedAt: deps.now?.(),
  });
}

/** Analyze AND persist. Returns the shareable slug + the stored report. */
export async function analyzeAndStore(
  target: AnalyzeTarget,
  deps: AnalyzePipelineDeps = {},
): Promise<StoredAnalysis> {
  const report = await analyzePackage(target, deps);
  const db = deps.db;
  const makeSlug = deps.makeSlug ?? defaultMakeSlug;

  if (!db) {
    throw new PipelineError("database unavailable — set DATABASE_URL", 503);
  }

  const inserted = await db
    .insert(analyses)
    .values({
      packageName: target.packageName,
      version: report.package.resolvedVersion,
      resultJson: JSON.stringify(report),
    })
    .returning({ id: analyses.id });

  const analysisId = inserted[0]?.id;
  if (analysisId === undefined) {
    throw new PipelineError("failed to store analysis", 500);
  }

  let slug = makeSlug();
  const shareInsert = await db
    .insert(shares)
    .values({ analysisId, slug })
    .onConflictDoNothing({ target: shares.slug })
    .returning({ id: shares.id, slug: shares.slug });

  if (!shareInsert[0]) {
    // Astronomically unlikely 12-hex collision; retry once deterministically.
    slug = makeSlug();
    const retry = await db
      .insert(shares)
      .values({ analysisId, slug })
      .onConflictDoNothing({ target: shares.slug })
      .returning({ id: shares.id, slug: shares.slug });
    if (!retry[0]) {
      throw new PipelineError("could not allocate a share slug", 500);
    }
    slug = retry[0].slug;
  }

  return { slug, analysisId, report };
}

export interface StoredReport {
  slug: string;
  packageName: string;
  version: string;
  createdAt: string;
  report: ReportJson;
}

export async function getReportBySlug(
  db: UnbundlerDb,
  slug: string,
): Promise<StoredReport | null> {
  if (!/^[0-9a-f]{12}$/.test(slug)) return null;
  const rows = await db
    .select({
      slug: shares.slug,
      packageName: analyses.packageName,
      version: analyses.version,
      createdAt: analyses.createdAt,
      resultJson: analyses.resultJson,
    })
    .from(shares)
    .innerJoin(analyses, eq(shares.analysisId, analyses.id))
    .where(eq(shares.slug, slug))
    .limit(1);

  const row = rows[0];
  if (!row) return null;
  try {
    const report = JSON.parse(row.resultJson) as ReportJson;
    return {
      slug: row.slug,
      packageName: row.packageName,
      version: row.version,
      createdAt: row.createdAt,
      report,
    };
  } catch {
    return null;
  }
}

export interface RecentAnalysis {
  slug: string;
  packageName: string;
  version: string;
  createdAt: string;
}

export async function getRecentAnalyses(
  db: UnbundlerDb,
  limit = 8,
): Promise<RecentAnalysis[]> {
  const rows = await db
    .select({
      slug: shares.slug,
      packageName: analyses.packageName,
      version: analyses.version,
      createdAt: analyses.createdAt,
    })
    .from(shares)
    .innerJoin(analyses, eq(shares.analysisId, analyses.id))
    .orderBy(desc(analyses.createdAt), desc(analyses.id))
    .limit(limit);
  return rows;
}
