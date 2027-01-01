import { NextResponse } from "next/server";
import { apiLimiter, clientIpFromHeaders } from "@/lib/ratelimit";
import { getReportBySlug } from "@/lib/pipeline";
import { getDb } from "@/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ slug: string }> },
) {
  const ip = clientIpFromHeaders(request.headers);
  const limit = apiLimiter.check(ip);
  if (!limit.ok) {
    return NextResponse.json(
      { error: "rate limit exceeded (10/min, 100/day per IP)" },
      { status: 429, headers: { "retry-after": String(limit.retryAfterSeconds) } },
    );
  }

  const { slug } = await params;
  const stored = await getReportBySlug(getDb(), slug);
  if (!stored) {
    return NextResponse.json({ error: "report not found" }, { status: 404 });
  }
  return NextResponse.json({
    slug: stored.slug,
    package_name: stored.packageName,
    version: stored.version,
    created_at: stored.createdAt,
    report: stored.report,
  });
}
