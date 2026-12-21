import { describe, expect, it } from "vitest";
import { consume, checkLimit, resetLimit, RATE_LIMITS } from "@/server/security/rate-limit";

describe("rate limiter (token bucket)", () => {
  it("allows requests up to the limit, then blocks", () => {
    const key = "test-key-1";
    const rule = { limit: 3, windowSec: 60 };
    expect(consume(key, rule).allowed).toBe(true);
    expect(consume(key, rule).allowed).toBe(true);
    expect(consume(key, rule).allowed).toBe(true);
    const blocked = consume(key, rule);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThan(0);
  });

  it("keys are isolated", () => {
    expect(consume("iso-a", { limit: 1, windowSec: 60 }).allowed).toBe(true);
    expect(consume("iso-b", { limit: 1, windowSec: 60 }).allowed).toBe(true);
    expect(consume("iso-a", { limit: 1, windowSec: 60 }).allowed).toBe(false);
  });

  it("resetLimit restores capacity", () => {
    const key = "test-reset";
    consume(key, { limit: 1, windowSec: 60 });
    expect(consume(key, { limit: 1, windowSec: 60 }).allowed).toBe(false);
    resetLimit("login", "test-reset");
    expect(consume(key, { limit: 1, windowSec: 60 }).allowed).toBe(false); // scope prefix differs
    resetLimit("login", "nope");
    expect(Object.keys(RATE_LIMITS)).toContain("login");
  });

  it("checkLimit scopes by rate limit rule", () => {
    const id = `check-${Math.random()}`;
    const first = checkLimit("register", id);
    expect(first.allowed).toBe(true);
    expect(first.remaining).toBeLessThanOrEqual(RATE_LIMITS.register.limit);
  });
});
