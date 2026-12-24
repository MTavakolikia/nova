import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi, clientIp } from "@/server/security/api";
import { prisma } from "@/server/db";
import { verifyPassword } from "@/server/auth/password";
import { createSession, setSessionCookie } from "@/server/auth/session";
import { audit } from "@/server/audit";
import { verifyTotp } from "@/server/auth/totp";
import { checkLimit } from "@/server/security/rate-limit";

const loginSchema = z.object({
  identifier: z.string().min(3).max(254), // email or username
  password: z.string().min(1).max(128),
  /** TOTP code — required when the account has 2FA enabled. */
  totp: z.string().regex(/^\d{6}$/).optional(),
});

/**
 * Login. Uniform failure response prevents user enumeration; login attempts
 * are rate limited per identifier AND per IP; sessions rotate on every login.
 * Two-factor: when enabled, the response asks for a TOTP code and no session
 * cookie is issued until it is provided (partially-authenticated attempt is
 * recorded only in-memory of the client round trip via the pending flag).
 */
export const POST = withApi(
  async ({ body, req, ip }) => {
    const input = body!;
    const identifier = input.identifier.toLowerCase().trim();

    const ipLimit = checkLimit("login", `ip:${clientIp(req)}`);
    const idLimit = checkLimit("login", `id:${identifier}`);
    if (!ipLimit.allowed || !idLimit.allowed) {
      await audit(null, "LOGIN_RATE_LIMITED", { ip, meta: { identifier: identifier.slice(0, 64) } });
      return NextResponse.json(
        { error: { code: "rate_limited", message: "Too many login attempts. Try again later." } },
        { status: 429, headers: { "Retry-After": String(Math.max(ipLimit.retryAfterSec, idLimit.retryAfterSec)) } }
      );
    }

    const user = await prisma.user.findFirst({
      where: {
        OR: [{ email: identifier }, { username: identifier }],
        deletedAt: null,
      },
      select: {
        id: true, email: true, username: true, displayName: true, passwordHash: true,
        emailVerified: true, role: true, suspendedAt: true,
        twoFactor: { select: { enabled: true } },
      },
    });

    const DUMMY_HASH = "$argon2id$v=19$m=19456,t=2,p=1$c29tZXNhbHRzb21lc2FsdA$LdRJmVZmQ5dlhVnKzG8kYKPog4BczQvGKYAPZShdXbE";
    const passwordOk = user?.passwordHash
      ? await verifyPassword(user.passwordHash, input.password)
      : await verifyPassword(DUMMY_HASH, input.password).catch(() => false);

    if (!user || !passwordOk) {
      await audit(user?.id ?? null, "LOGIN_FAILED", { ip, userAgent: req.headers.get("user-agent") ?? undefined });
      // Uniform message — no hint whether the account exists.
      return NextResponse.json({ error: { code: "invalid_credentials", message: "Invalid credentials" } }, { status: 401 });
    }

    // Suspended accounts cannot sign in. Checked after password verification
    // so the state is never disclosed to someone without valid credentials.
    if (user.suspendedAt) {
      await audit(user.id, "LOGIN_SUSPENDED_BLOCKED", { ip });
      return NextResponse.json(
        { error: { code: "account_suspended", message: "This account has been suspended" } },
        { status: 403 }
      );
    }

    // 2FA: verify the TOTP code against the encrypted secret before issuing
    // any session. A missing/invalid code gets a uniform error (same shape as
    // bad credentials) so the response does not reveal 2FA enrollment.
    if (user.twoFactor?.enabled) {
      const twoFa = await prisma.twoFactorSecret.findUnique({ where: { userId: user.id } });
      const ok = twoFa && input.totp ? verifyTotp(twoFa.encryptedData, input.totp) : false;
      if (!ok) {
        await audit(user.id, "LOGIN_2FA_FAILED", { ip });
        return NextResponse.json({ error: { code: "invalid_credentials", message: "Invalid credentials" } }, { status: 401 });
      }
    }

    const session = await createSession(user.id, {
      deviceName: deviceNameFromUA(req.headers.get("user-agent")),
      userAgent: req.headers.get("user-agent") ?? "",
      ip,
      mfaSatisfied: true,
    });
    await audit(user.id, "LOGIN", { ip, userAgent: req.headers.get("user-agent") ?? undefined });

    const res = NextResponse.json({
      user: {
        id: user.id, email: user.email, username: user.username,
        displayName: user.displayName, emailVerified: user.emailVerified !== null,
        role: user.role,
      },
    });
    setSessionCookie(res, session.token);
    return res;
  },
  { body: loginSchema, rateLimit: "login" }
);

function deviceNameFromUA(ua: string | null): string {
  if (!ua) return "Unknown device";
  if (/iphone|ipad/i.test(ua)) return "iOS device";
  if (/android/i.test(ua)) return "Android device";
  if (/macintosh/i.test(ua)) return "Mac";
  if (/windows/i.test(ua)) return "Windows PC";
  if (/linux/i.test(ua)) return "Linux PC";
  return "Web browser";
}
