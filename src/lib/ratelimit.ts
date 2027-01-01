/**
 * In-memory rate limiting: a token bucket for the per-minute limit plus a
 * fixed daily cap, keyed by client IP (x-forwarded-for first hop).
 *
 * HONEST LIMITATION: state lives in one process' memory. With multiple
 * serverless instances each instance has its own counters, so the real limits
 * are per-instance, not global. (Documented in the README; swap for a shared
 * store — e.g. Turso — if strict global limits matter.)
 */

export interface RateLimitResult {
  ok: boolean;
  remainingMinute: number;
  remainingDay: number;
  retryAfterSeconds: number;
}

export interface Bucket {
  tokens: number;
  lastRefillMs: number;
  dayStartMs: number;
  dayCount: number;
}

export interface RateLimiterOptions {
  perMinute?: number;
  perDay?: number;
  /** injectable clock for tests */
  now?: () => number;
  maxTrackedKeys?: number;
}

export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private readonly perMinute: number;
  private readonly perDay: number;
  private readonly nowFn: () => number;
  private readonly maxTrackedKeys: number;

  constructor(options: RateLimiterOptions = {}) {
    this.perMinute = options.perMinute ?? 10;
    this.perDay = options.perDay ?? 100;
    this.nowFn = options.now ?? Date.now;
    this.maxTrackedKeys = options.maxTrackedKeys ?? 10_000;
  }

  check(key: string): RateLimitResult {
    const now = this.nowFn();
    this.sweepIfLarge(now);

    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { tokens: this.perMinute, lastRefillMs: now, dayStartMs: now, dayCount: 0 };
      this.buckets.set(key, bucket);
    }

    // Continuous refill: perMinute tokens per 60_000 ms.
    const elapsed = Math.max(0, now - bucket.lastRefillMs);
    bucket.tokens = Math.min(this.perMinute, bucket.tokens + (elapsed / 60_000) * this.perMinute);
    bucket.lastRefillMs = now;

    // Daily window reset.
    if (now - bucket.dayStartMs >= 86_400_000) {
      bucket.dayStartMs = now;
      bucket.dayCount = 0;
    }

    if (bucket.dayCount >= this.perDay) {
      return {
        ok: false,
        remainingMinute: Math.floor(bucket.tokens),
        remainingDay: 0,
        retryAfterSeconds: Math.max(1, Math.ceil((bucket.dayStartMs + 86_400_000 - now) / 1000)),
      };
    }
    if (bucket.tokens < 1) {
      const tokensNeeded = 1 - bucket.tokens;
      const refillPerMs = this.perMinute / 60_000;
      return {
        ok: false,
        remainingMinute: 0,
        remainingDay: this.perDay - bucket.dayCount,
        retryAfterSeconds: Math.max(1, Math.ceil(tokensNeeded / refillPerMs / 1000)),
      };
    }

    bucket.tokens -= 1;
    bucket.dayCount += 1;
    return {
      ok: true,
      remainingMinute: Math.floor(bucket.tokens),
      remainingDay: this.perDay - bucket.dayCount,
      retryAfterSeconds: 0,
    };
  }

  private sweepIfLarge(now: number): void {
    if (this.buckets.size <= this.maxTrackedKeys) return;
    for (const [key, bucket] of this.buckets) {
      const staleMinute = now - bucket.lastRefillMs > 3_600_000;
      const staleDay = now - bucket.dayStartMs > 86_400_000;
      if (staleMinute && staleDay) this.buckets.delete(key);
      if (this.buckets.size <= this.maxTrackedKeys / 2) break;
    }
  }
}

/** Shared limiter for API routes: 10 requests/min + 100 requests/day per IP. */
export const apiLimiter = new RateLimiter({ perMinute: 10, perDay: 100 });

/** x-forwarded-for FIRST hop (left-most), else x-real-ip, else "unknown". */
export function clientIpFromHeaders(headers: Headers): string {
  const xff = headers.get("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }
  return headers.get("x-real-ip")?.trim() || "unknown";
}
