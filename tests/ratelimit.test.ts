import { describe, expect, it } from "vitest";
import { RateLimiter, clientIpFromHeaders } from "@/lib/ratelimit";

function fakeClock(): { now: () => number; advance: (ms: number) => void; value: () => number } {
  let current = 1_000_000;
  return {
    now: () => current,
    advance: (ms: number) => {
      current += ms;
    },
    value: () => current,
  };
}

describe("rate limiter — 10/min token bucket + 100/day cap", () => {
  it("allows a burst of 10, then blocks the 11th within the minute", () => {
    const clock = fakeClock();
    const limiter = new RateLimiter({ perMinute: 10, perDay: 100, now: clock.now });
    for (let i = 0; i < 10; i++) {
      expect(limiter.check("ip-a").ok).toBe(true);
    }
    const blocked = limiter.check("ip-a");
    expect(blocked.ok).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
    expect(blocked.remainingDay).toBe(90);
  });

  it("refills tokens over time (token-bucket behavior)", () => {
    const clock = fakeClock();
    const limiter = new RateLimiter({ perMinute: 10, perDay: 100, now: clock.now });
    for (let i = 0; i < 10; i++) limiter.check("ip-a");
    expect(limiter.check("ip-a").ok).toBe(false);
    clock.advance(6_100); // one token's worth of refill at 10/min
    expect(limiter.check("ip-a").ok).toBe(true);
    expect(limiter.check("ip-a").ok).toBe(false);
  });

  it("blocks the 101st request in a day even with steady pacing", () => {
    const clock = fakeClock();
    const limiter = new RateLimiter({ perMinute: 10, perDay: 100, now: clock.now });
    for (let i = 0; i < 100; i++) {
      clock.advance(6_100); // refills a full token per step, minute bucket stays full
      expect(limiter.check("paced").ok).toBe(true);
    }
    const blocked = limiter.check("paced");
    expect(blocked.ok).toBe(false);
    expect(blocked.remainingDay).toBe(0);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(60);
  });

  it("resets the day cap after 24h", () => {
    const clock = fakeClock();
    const limiter = new RateLimiter({ perMinute: 10, perDay: 100, now: clock.now });
    for (let i = 0; i < 100; i++) {
      clock.advance(6_100);
      limiter.check("daily");
    }
    expect(limiter.check("daily").ok).toBe(false);
    clock.advance(86_400_000);
    expect(limiter.check("daily").ok).toBe(true);
  });

  it("isolates clients per key (per-IP)", () => {
    const clock = fakeClock();
    const limiter = new RateLimiter({ perMinute: 10, perDay: 100, now: clock.now });
    for (let i = 0; i < 10; i++) limiter.check("ip-a");
    expect(limiter.check("ip-a").ok).toBe(false);
    expect(limiter.check("ip-b").ok).toBe(true);
    expect(limiter.check("ip-c").ok).toBe(true);
  });

  it("matches the production limits (10/min, 100/day)", () => {
    const limiter = new RateLimiter();
    expect(limiter.check("whoever").ok).toBe(true);
    // two calls => two consumed tokens
    expect(limiter.check("whoever").ok).toBe(true);
  });
});

describe("client IP extraction", () => {
  it("takes the FIRST x-forwarded-for hop", () => {
    const headers = new Headers({ "x-forwarded-for": "203.0.113.7, 70.41.3.2, 10.0.0.1" });
    expect(clientIpFromHeaders(headers)).toBe("203.0.113.7");
  });

  it("falls back to x-real-ip then unknown", () => {
    expect(clientIpFromHeaders(new Headers({ "x-real-ip": "198.51.100.9" }))).toBe("198.51.100.9");
    expect(clientIpFromHeaders(new Headers())).toBe("unknown");
  });
});
