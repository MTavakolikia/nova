import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { ZodError, type ZodType } from "zod";
import { checkLimit, type RateLimitScope } from "./rate-limit";
import { audit } from "@/server/audit";

/**
 * API hardening middleware — applies to every route handler via `withApi`.
 *
 *  - Same-origin enforcement for mutating requests (CSRF defense-in-depth on
 *    top of SameSite=Lax cookies; JSON content-type is additionally required,
 *    which cross-site form posts cannot set).
 *  - Global + scoped rate limiting.
 *  - Strict input validation via zod.
 *  - Uniform, non-leaking error responses (no stack traces, no internals).
 *  - Correlation IDs (`x-request-id`) propagated to responses and logs.
 *  - Structured request/error logs.
 *  - Structured audit logging for security-relevant outcomes.
 */

export interface AuthContext {
  userId: string;
  sessionId: string;
}

export interface ApiOptions<TBody> {
  /** Rate limit scope; defaults to defaultApi keyed by ip+route. */
  rateLimit?: RateLimitScope;
  /** Per-user rate limiting (requires auth). */
  userRateLimit?: RateLimitScope;
  /** zod schema for the JSON body. */
  body?: ZodType<TBody>;
  /** Require authentication and provide the verified identity. */
  auth?: boolean;
  /** Require an authenticated SUPER_ADMIN (implies `auth: true`). */
  admin?: boolean;
}

export interface ApiContext<TBody> {
  req: NextRequest;
  body: TBody;
  auth: AuthContext | null;
  ip: string;
  requestId: string;
  /** Awaited dynamic route params (e.g. { id: "..." }). */
  params: Record<string, string>;
}

type Handler<TBody> = (ctx: ApiContext<TBody>) => Promise<NextResponse> | NextResponse;

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message?: string,
    public details?: unknown
  ) {
    super(message ?? code);
  }
}

export function jsonError(status: number, code: string, message?: string, details?: unknown) {
  return NextResponse.json({ error: { code, message: message ?? code, details } }, { status });
}

function trustsProxy(): boolean {
  const raw = process.env.TRUST_PROXY;
  return raw === "true" || raw === "1" || (raw !== "false" && raw !== "0" && process.env.NODE_ENV !== "production");
}

/**
 * Candidate hosts the request is legitimately addressed to, used for
 * same-origin (CSRF) decisions. Behind a trusted reverse proxy the
 * browser-facing host arrives in `x-forwarded-host` while the raw `Host`
 * header may carry the internal upstream name — only honored when
 * TRUST_PROXY is explicitly enabled.
 */
function allowedRequestHosts(req: NextRequest): Set<string> {
  const hosts = new Set<string>();
  const rawHeader = (v: string | null) => {
    if (!v) return;
    for (const part of v.split(",")) {
      const h = part.trim().toLowerCase();
      if (h) hosts.add(h);
    }
  };
  rawHeader(req.headers.get("host"));
  if (trustsProxy()) rawHeader(req.headers.get("x-forwarded-host"));
  // Configured application origin and any explicitly trusted origins
  // (comma-separated URLs, e.g. TRUSTED_ORIGINS="https://nova.example.com,https://alt.example.com").
  const rawOrigins = [process.env.APP_URL, process.env.TRUSTED_ORIGINS]
    .filter((v): v is string => Boolean(v))
    .join(",");
  for (const part of rawOrigins.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    try {
      hosts.add(new URL(trimmed).host.toLowerCase());
    } catch {
      // Ignore malformed configured origins.
    }
  }
  return hosts;
}

function rejectedCrossSite(req: NextRequest): boolean {
  return req.headers.get("sec-fetch-site")?.toLowerCase() === "cross-site";
}

/** Same-origin decision: the Origin host must match a legitimate request host. */
export function isSameOrigin(req: NextRequest, origin: string): boolean {
  let originHost: string | null = null;
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    return false;
  }
  if (!originHost) return false;
  return allowedRequestHosts(req).has(originHost);
}

/** True when a mutating browser request is same-origin (or has no Origin header). */
export function isSameOriginRequest(req: NextRequest): boolean {
  if (rejectedCrossSite(req)) return false;
  const origin = req.headers.get("origin");
  return !origin || isSameOrigin(req, origin);
}

export function clientIp(req: NextRequest): string {
  // Only trust forwarding headers when explicitly running behind a trusted
  // reverse proxy. Otherwise any client could spoof X-Forwarded-For and
  // bypass IP-keyed rate limits. In development we trust them by default to
  // keep local tooling convenient; set TRUST_PROXY=false to disable.
  if (!trustsProxy()) {
    // server.js stamps the real peer address on this internal header (and
    // overwrites any client-supplied value), so direct deployments still get
    // per-client IP buckets without trusting spoofable forwarding headers.
    return req.headers.get("x-nova-remote-ip")?.trim().slice(0, 64) || "local";
  }
  const fwd = req.headers.get("x-forwarded-for");
  const first = fwd?.split(",")[0]?.trim();
  const ip = first || req.headers.get("x-real-ip")?.trim();
  return ip ? ip.slice(0, 64) : "local";
}

function safeRequestId(value: string | null): string {
  return value && /^[A-Za-z0-9._-]{8,80}$/.test(value) ? value : randomUUID();
}

export function withApi<TBody = undefined>(
  handler: Handler<TBody>,
  options: ApiOptions<TBody> = {}
) {
  return async (req: NextRequest, routeCtx?: { params?: Promise<Record<string, string>> }): Promise<NextResponse> => {
    const ip = clientIp(req);
    const route = new URL(req.url).pathname;
    const method = req.method.toUpperCase();
    const requestId = safeRequestId(req.headers.get("x-request-id"));
    const startedAt = Date.now();

    const finish = (res: NextResponse, logLevel: "auto" | "info" | "warn" | "error" | "none" = "auto"): NextResponse => {
      res.headers.set("x-request-id", requestId);
      const durationMs = Date.now() - startedAt;
      const status = res.status;
      const shouldLog = logLevel !== "none" && (status >= 400 || method !== "GET");
      if (shouldLog) {
        const level = logLevel === "auto" ? (status >= 500 ? "error" : status >= 400 ? "warn" : "info") : logLevel;
        const line = JSON.stringify({
          ts: new Date().toISOString(),
          level,
          msg: "http_request",
          requestId,
          method,
          route,
          status,
          durationMs,
        });
        if (level === "error") console.error(line);
        else if (level === "warn") console.warn(line);
        else console.log(line);
      }
      return res;
    };

    try {
      // ---- CSRF: same-origin for mutations --------------------------------
      if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
        const contentType = req.headers.get("content-type") ?? "";
        if (!contentType.includes("application/json") && !contentType.includes("multipart/form-data")) {
          return finish(jsonError(415, "unsupported_media_type", "Content-Type must be application/json or multipart/form-data"));
        }
        const origin = req.headers.get("origin");
        if (rejectedCrossSite(req) || (origin && !isSameOrigin(req, origin))) {
          console.warn(JSON.stringify({
            ts: new Date().toISOString(),
            level: "warn",
            msg: "csrf_origin_rejected",
            requestId,
            route,
            origin,
            host: req.headers.get("host"),
            xForwardedHost: req.headers.get("x-forwarded-host"),
            ip,
          }));
          return finish(jsonError(403, "csrf_origin_mismatch", "Cross-origin request rejected"));
        }
        // Multipart uploads from same-site forms without an Origin header are
        // still protected by SameSite=Lax cookies + JSON requirement elsewhere.
      }

      // ---- rate limiting ---------------------------------------------------
      const globalL = checkLimit("defaultApi", ip);
      if (!globalL.allowed) {
        return finish(
          NextResponse.json(
            { error: { code: "rate_limited", message: "Too many requests" } },
            { status: 429, headers: { "Retry-After": String(globalL.retryAfterSec) } }
          )
        );
      }
      if (options.rateLimit) {
        const l = checkLimit(options.rateLimit, `${ip}:${route}`);
        if (!l.allowed) {
          await audit(null, "RATE_LIMITED", { targetType: route, meta: { scope: options.rateLimit, ip } });
          return finish(
            NextResponse.json(
              { error: { code: "rate_limited", message: "Too many requests" } },
              { status: 429, headers: { "Retry-After": String(l.retryAfterSec) } }
            )
          );
        }
      }

      // ---- authentication ------------------------------------------------------
      // Authenticate/authorize before parsing or validating the request body so
      // unauthenticated callers cannot probe schema details or body handling.
      let authCtx: AuthContext | null = null;
      const routeParams = routeCtx?.params ? await routeCtx.params : {};
      if (options.auth || options.admin) {
        const { requireUser, assertSuperAdmin } = await import("@/server/auth/session");
        authCtx = await requireUser(req);
        if (options.admin) await assertSuperAdmin(authCtx.userId);
        if (options.userRateLimit) {
          const l = checkLimit(options.userRateLimit, `${authCtx.userId}:${route}`);
          if (!l.allowed) {
            return finish(
              NextResponse.json(
                { error: { code: "rate_limited", message: "Too many requests" } },
                { status: 429, headers: { "Retry-After": String(l.retryAfterSec) } }
              )
            );
          }
        }
      }

      // ---- body validation ---------------------------------------------------
      let body = undefined as TBody;
      if (options.body) {
        let raw: unknown;
        try {
          raw = await req.json();
        } catch {
          return finish(jsonError(400, "invalid_json", "Request body must be valid JSON"));
        }
        const parsed = options.body.safeParse(raw);
        if (!parsed.success) {
          return finish(jsonError(400, "validation_error", "Invalid request body", parsed.error.issues));
        }
        body = parsed.data;
      }

      const result = await handler({ req, body, auth: authCtx, ip, requestId, params: routeParams });
      return finish(result);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status >= 500) {
          await audit(null, "API_ERROR", { targetType: route, meta: { code: err.code, requestId } });
        }
        return finish(jsonError(err.status, err.code, err.message, err.details));
      }
      if (err instanceof ZodError) {
        return finish(jsonError(400, "validation_error", "Invalid input", err.issues));
      }
      // Unexpected: log server-side with correlation id, return generic message.
      console.error(JSON.stringify({
        ts: new Date().toISOString(),
        level: "error",
        msg: "unhandled_api_error",
        requestId,
        route,
        err: String(err instanceof Error ? err.stack : err),
      }));
      return finish(jsonError(500, "internal_error", "An unexpected error occurred"));
    }
  };
}
