/**
 * In-process rate limiter (token bucket per key).
 *
 * This is the single-instance fallback for the Redis-backed limiter. The
 * exported interface (`consume/checkLimit/resetLimit`) is what all call sites
 * depend on, so swapping in a Redis implementation for multi-instance
 * deployments requires no call-site changes — see docs/deployment.md.
 *
 * NOTE: an in-process limiter resets on restart and does not share state
 * across instances. Production deployments with >1 instance MUST configure
 * REDIS_URL.
 */

interface Bucket {
  tokens: number;
  lastRefill: number;
}

const buckets = new Map<string, Bucket>();

export interface RateLimitRule {
  /** Max requests allowed within the window (sustained rate). */
  limit: number;
  /** Refill window seconds — tokens refill continuously. */
  windowSec: number;
}

export const RATE_LIMITS = {
  login: { limit: 10, windowSec: 60 },
  register: { limit: 5, windowSec: 3600 },
  passwordReset: { limit: 5, windowSec: 3600 },
  emailVerify: { limit: 10, windowSec: 3600 },
  messageSend: { limit: 60, windowSec: 60 },
  conversationCreate: { limit: 20, windowSec: 3600 },
  fileUpload: { limit: 30, windowSec: 3600 },
  aiRequest: { limit: 40, windowSec: 60 },
  aiAction: { limit: 20, windowSec: 60 },
  search: { limit: 60, windowSec: 60 },
  defaultApi: { limit: 300, windowSec: 60 },
  reaction: { limit: 60, windowSec: 60 },
  pushSubscribe: { limit: 30, windowSec: 3600 },
  pushTest: { limit: 5, windowSec: 600 },
  scheduledMessage: { limit: 60, windowSec: 60 },
  adminMessage: { limit: 30, windowSec: 3600 },
} as const satisfies Record<string, RateLimitRule>;

export type RateLimitScope = keyof typeof RATE_LIMITS;

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
}

export function consume(key: string, rule: RateLimitRule): RateLimitResult {
  const now = Date.now();
  const refillPerMs = rule.limit / (rule.windowSec * 1000);
  let bucket = buckets.get(key);
  if (!bucket) {
    bucket = { tokens: rule.limit, lastRefill: now };
    buckets.set(key, bucket);
  }
  const elapsed = now - bucket.lastRefill;
  bucket.tokens = Math.min(rule.limit, bucket.tokens + elapsed * refillPerMs);
  bucket.lastRefill = now;

  if (bucket.tokens >= 1) {
    bucket.tokens -= 1;
    return { allowed: true, remaining: Math.floor(bucket.tokens), retryAfterSec: 0 };
  }
  const waitMs = (1 - bucket.tokens) / refillPerMs;
  return { allowed: false, remaining: 0, retryAfterSec: Math.ceil(waitMs / 1000) };
}

export function checkLimit(scope: RateLimitScope, identifier: string): RateLimitResult {
  const rule = RATE_LIMITS[scope];
  return consume(`${scope}:${identifier}`, rule);
}

export function resetLimit(scope: RateLimitScope, identifier: string): void {
  buckets.delete(`${scope}:${identifier}`);
}

/** Best-effort periodic cleanup so the map does not grow unbounded. */
if (typeof setInterval !== "undefined") {
  const cleaner: ReturnType<typeof setInterval> = setInterval(() => {
    const now = Date.now();
    for (const [key, bucket] of buckets) {
      const scope = key.split(":")[0] as RateLimitScope;
      const rule = (RATE_LIMITS as Record<string, RateLimitRule | undefined>)[scope];
      if (rule && now - bucket.lastRefill > rule.windowSec * 2000) buckets.delete(key);
    }
  }, 300_000);
  if (typeof cleaner.unref === "function") cleaner.unref();
}
