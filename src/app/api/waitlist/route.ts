import { NextResponse } from "next/server";
import { apiLimiter, clientIpFromHeaders } from "@/lib/ratelimit";
import { EmailSchema, firstZodError } from "@/lib/validate";
import { getDb } from "@/db";
import { waitlist } from "@/db/schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UNIQUE_VIOLATION = /UNIQUE constraint failed|constraint failed/i;

export async function POST(request: Request) {
  const ip = clientIpFromHeaders(request.headers);
  const limit = apiLimiter.check(ip);
  if (!limit.ok) {
    return NextResponse.json(
      { error: "rate limit exceeded (10/min, 100/day per IP)" },
      { status: 429, headers: { "retry-after": String(limit.retryAfterSeconds) } },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "body must be JSON: {\"email\": \"...\"}" }, { status: 400 });
  }
  const parsed = EmailSchema.safeParse(
    typeof body === "object" && body !== null ? (body as Record<string, unknown>)["email"] : undefined,
  );
  if (!parsed.success) {
    return NextResponse.json({ error: firstZodError(parsed.error) }, { status: 400 });
  }

  try {
    await getDb().insert(waitlist).values({ email: parsed.data });
    return NextResponse.json({ ok: true, already: false });
  } catch (error) {
    // drizzle wraps driver errors (DrizzleQueryError), so inspect the whole chain.
    const messages: string[] = [];
    let current: unknown = error;
    for (let depth = 0; depth < 4 && current instanceof Error; depth++) {
      messages.push(current.message);
      const code = (current as Error & { code?: string }).code;
      if (code) messages.push(code);
      current = (current as Error & { cause?: unknown }).cause;
    }
    const all = messages.join(" | ");
    if (UNIQUE_VIOLATION.test(all) || /SQLITE_CONSTRAINT/.test(all)) {
      // Honest idempotent response — no fake "success theater", just the truth.
      return NextResponse.json({ ok: true, already: true });
    }
    if (/no such table/i.test(all)) {
      return NextResponse.json(
        { error: "waitlist storage unavailable (run `npm run db:push`)" },
        { status: 503 },
      );
    }
    return NextResponse.json({ error: "could not join waitlist" }, { status: 500 });
  }
}
