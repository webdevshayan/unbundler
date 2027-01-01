import { NextResponse } from "next/server";
import { apiLimiter, clientIpFromHeaders } from "@/lib/ratelimit";
import { AnalyzeRequestSchema, PackageNameSchema, firstZodError } from "@/lib/validate";
import { PipelineError, analyzeAndStore } from "@/lib/pipeline";
import { getDb } from "@/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

interface UploadResult {
  packageName: string;
  versionRange?: string;
}

async function parseJsonBody(request: Request): Promise<UploadResult> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new PipelineError("body must be JSON: {\"package_name\": \"...\", \"version\": \"...\"}");
  }
  const parsed = AnalyzeRequestSchema.safeParse(body);
  if (!parsed.success) {
    throw new PipelineError(firstZodError(parsed.error));
  }
  return { packageName: parsed.data.package_name, versionRange: parsed.data.version };
}

/**
 * Multipart upload: a package.json file (+ optional `package` field choosing
 * one of its dependencies). The dependency's own version spec is used when it
 * looks like a plain semver range; git URLs / file: / workspace:* fall back to
 * latest, honestly.
 */
async function parseMultipartBody(request: Request): Promise<UploadResult> {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    throw new PipelineError("expected multipart/form-data with a package.json file");
  }
  const file = form.get("package_json") ?? form.get("file");
  if (!(file instanceof File)) {
    throw new PipelineError("missing package.json file (field name: package_json)");
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new PipelineError(`package.json upload larger than ${MAX_UPLOAD_BYTES} bytes`);
  }
  let parsedFile: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
  try {
    parsedFile = JSON.parse(await file.text());
  } catch {
    throw new PipelineError("uploaded package.json is not valid JSON");
  }
  const dependencies = { ...(parsedFile.devDependencies ?? {}), ...(parsedFile.dependencies ?? {}) };
  const names = Object.keys(dependencies).sort();
  if (names.length === 0) {
    throw new PipelineError("uploaded package.json declares no dependencies to analyze");
  }

  const requested = form.get("package");
  let packageName: string;
  let versionRange: string | undefined;
  if (typeof requested === "string" && requested !== "") {
    const check = PackageNameSchema.safeParse(requested.trim());
    if (!check.success) throw new PipelineError(firstZodError(check.error));
    packageName = check.data;
    if (!(packageName in dependencies)) {
      throw new PipelineError(`'${packageName}' is not a dependency of the uploaded package.json`);
    }
  } else {
    packageName = names[0] as string;
  }

  const spec = dependencies[packageName];
  if (typeof spec === "string" && /^[0-9^~><=* vx.,|-]+$/.test(spec) && !spec.includes(":")) {
    versionRange = spec;
  }
  return { packageName, versionRange };
}

export async function POST(request: Request) {
  const ip = clientIpFromHeaders(request.headers);
  const limit = apiLimiter.check(ip);
  if (!limit.ok) {
    return NextResponse.json(
      {
        error: "rate limit exceeded (10/min, 100/day per IP)",
        retry_after_seconds: limit.retryAfterSeconds,
      },
      {
        status: 429,
        headers: { "retry-after": String(limit.retryAfterSeconds) },
      },
    );
  }

  try {
    const contentType = request.headers.get("content-type") ?? "";
    const target = contentType.includes("multipart/form-data")
      ? await parseMultipartBody(request)
      : await parseJsonBody(request);

    const db = getDb();
    const { slug, report } = await analyzeAndStore(
      { packageName: target.packageName, versionRange: target.versionRange },
      { db },
    );
    return NextResponse.json({ slug, report });
  } catch (error) {
    if (error instanceof PipelineError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    const message = error instanceof Error ? error.message : "analysis failed";
    const isNotFound = /\(HTTP 404\)|no version of|has no versions/.test(message);
    // Raw upstream/internal error text stays in server logs; callers get a
    // generic message only.
    console.error("[analyze] pipeline failure:", message);
    return NextResponse.json(
      { error: isNotFound ? "package or version not found" : "analysis failed" },
      { status: isNotFound ? 404 : 502 },
    );
  }
}
