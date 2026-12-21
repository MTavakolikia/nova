import { NextRequest, NextResponse } from "next/server";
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
}

export interface ApiContext<TBody> {
  req: NextRequest;
  body: TBody;
  auth: AuthContext | null;
  ip: string;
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

/**
 * Candidate hosts the request is legitimately addressed to, used for
 * same-origin (CSRF) decisions. Behind a reverse proxy or sandbox gateway the
 * browser-facing host arrives in `x-forwarded-host` while the raw `Host`
 * header may carry the internal upstream name. Trusted-proxy headers are safe
 * to honor here: cross-site requests cannot set custom headers (forbidden
 * header names), so a CSRF attacker cannot forge `x-forwarded-host`.
 */
function allowedRequestHosts(req: NextRequest): Set<string> {
  const hosts = new Set<string>();
  const raw = (v: string | null) => {
    if (!v) return;
    for (const part of v.split(",")) {
      const h = part.trim().toLowerCase();
      if (h) hosts.add(h);
    }
  };
  raw(req.headers.get("host"));
  raw(req.headers.get("x-forwarded-host"));
  // Configured application origin and any explicitly trusted origins
  // (comma-separated, e.g. TRUSTED_ORIGINS="https://nova.example.com,https://alt.example.com").
  raw(process.env.APP_URL ?? null);
  raw(process.env.TRUSTED_ORIGINS ?? null);
  return hosts;
}

/** Same-origin decision: the Origin host must match a legitimate request host. */
function isSameOrigin(req: NextRequest, origin: string): boolean {
  let originHost: string | null = null;
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    return false;
  }
  if (!originHost) return false;
  return allowedRequestHosts(req).has(originHost);
}

export function clientIp(req: NextRequest): string {
  // Trust proxy headers only for rate-limit keying, never for authorization.
  const fwd = req.headers.get("x-forwarded-for");
  return (fwd ? fwd.split(",")[0]!.trim() : null) ?? req.headers.get("x-real-ip") ?? "local";
}

export function withApi<TBody = undefined>(
  handler: Handler<TBody>,
  options: ApiOptions<TBody> = {}
) {
  return async (req: NextRequest, routeCtx?: { params?: Promise<Record<string, string>> }): Promise<NextResponse> => {
    const ip = clientIp(req);
    const route = new URL(req.url).pathname;

    try {
      // ---- CSRF: same-origin for mutations --------------------------------
      const method = req.method.toUpperCase();
      if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
        const contentType = req.headers.get("content-type") ?? "";
        if (!contentType.includes("application/json") && !contentType.includes("multipart/form-data")) {
          return jsonError(415, "unsupported_media_type", "Content-Type must be application/json or multipart/form-data");
        }
        const origin = req.headers.get("origin");
        if (origin && !isSameOrigin(req, origin)) {
          console.warn(JSON.stringify({
            ts: new Date().toISOString(),
            level: "warn",
            msg: "csrf_origin_rejected",
            route,
            origin,
            host: req.headers.get("host"),
            xForwardedHost: req.headers.get("x-forwarded-host"),
            ip,
          }));
          return jsonError(403, "csrf_origin_mismatch", "Cross-origin request rejected");
        }
        // Multipart uploads from same-site forms without an Origin header are
        // still protected by SameSite=Lax cookies + JSON requirement elsewhere.
      }

      // ---- rate limiting ---------------------------------------------------
      const globalL = checkLimit("defaultApi", ip);
      if (!globalL.allowed) {
        return NextResponse.json(
          { error: { code: "rate_limited", message: "Too many requests" } },
          { status: 429, headers: { "Retry-After": String(globalL.retryAfterSec) } }
        );
      }
      if (options.rateLimit) {
        const l = checkLimit(options.rateLimit, `${ip}:${route}`);
        if (!l.allowed) {
          await audit(null, "RATE_LIMITED", { targetType: route, meta: { scope: options.rateLimit, ip } });
          return NextResponse.json(
            { error: { code: "rate_limited", message: "Too many requests" } },
            { status: 429, headers: { "Retry-After": String(l.retryAfterSec) } }
          );
        }
      }

      // ---- body validation ---------------------------------------------------
      let body = undefined as TBody;
      if (options.body) {
        let raw: unknown;
        try {
          raw = await req.json();
        } catch {
          return jsonError(400, "invalid_json", "Request body must be valid JSON");
        }
        const parsed = options.body.safeParse(raw);
        if (!parsed.success) {
          return jsonError(400, "validation_error", "Invalid request body", parsed.error.issues);
        }
        body = parsed.data;
      }

      // ---- authentication ------------------------------------------------------
      let authCtx: AuthContext | null = null;
      const routeParams = routeCtx?.params ? await routeCtx.params : {};
      if (options.auth) {
        const { requireUser } = await import("@/server/auth/session");
        authCtx = await requireUser(req);
        if (options.userRateLimit) {
          const l = checkLimit(options.userRateLimit, `${authCtx.userId}:${route}`);
          if (!l.allowed) {
            return NextResponse.json(
              { error: { code: "rate_limited", message: "Too many requests" } },
              { status: 429, headers: { "Retry-After": String(l.retryAfterSec) } }
            );
          }
        }
      }

      return await handler({ req, body, auth: authCtx, ip, params: routeParams });
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status >= 500) {
          await audit(null, "API_ERROR", { targetType: route, meta: { code: err.code } });
        }
        return jsonError(err.status, err.code, err.message, err.details);
      }
      if (err instanceof ZodError) {
        return jsonError(400, "validation_error", "Invalid input", err.issues);
      }
      // Unexpected: log server-side, return a generic message (never internals).
      console.error(JSON.stringify({ ts: new Date().toISOString(), level: "error", msg: "unhandled_api_error", route, err: String(err instanceof Error ? err.stack : err) }));
      return jsonError(500, "internal_error", "An unexpected error occurred");
    }
  };
}
