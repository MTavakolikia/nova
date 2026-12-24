import { createHash, randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/server/db";
import { isProd } from "@/lib/env";
import { ApiError } from "@/server/security/api";

/**
 * Session management.
 *
 *  - Opaque 256-bit tokens; only SHA-256 hashes are persisted.
 *  - HttpOnly + SameSite=Lax + Secure(in production) cookies.
 *  - Session rotation on every login (prevents fixation).
 *  - Absolute expiry (30d) + sliding last-active updates.
 *  - Revocation list honored on every request and every WS connection.
 */

export const SESSION_COOKIE = "nova_session";
const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function generateToken(): string {
  return randomBytes(32).toString("base64url");
}

export interface CreatedSession {
  token: string;
  sessionId: string;
  expiresAt: Date;
}

export async function createSession(
  userId: string,
  meta: { deviceName?: string; userAgent?: string; ip?: string; mfaSatisfied?: boolean }
): Promise<CreatedSession> {
  const token = generateToken();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  const session = await prisma.session.create({
    data: {
      userId,
      tokenHash: sha256(token),
      deviceName: meta.deviceName?.slice(0, 120) ?? "Unknown device",
      userAgent: meta.userAgent?.slice(0, 300) ?? "",
      ip: meta.ip?.slice(0, 64) ?? "",
      mfaSatisfied: meta.mfaSatisfied ?? false,
      expiresAt,
    },
  });
  return { token, sessionId: session.id, expiresAt };
}

export function sessionCookieOptions() {
  return {
    httpOnly: true as const,
    sameSite: "lax" as const,
    secure: isProd(),
    path: "/",
    maxAge: SESSION_TTL_MS / 1000,
  };
}

export function setSessionCookie(res: NextResponse, token: string) {
  res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions());
}

export function clearSessionCookie(res: NextResponse) {
  res.cookies.set(SESSION_COOKIE, "", { ...sessionCookieOptions(), maxAge: 0 });
}

/** Validate the session of an incoming API request. Throws 401 ApiError if invalid. */
export async function requireUser(req: NextRequest): Promise<{ userId: string; sessionId: string }> {
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  if (!token) throw new ApiError(401, "unauthorized", "Authentication required");
  return validateSessionToken(token);
}

export async function validateSessionToken(token: string): Promise<{ userId: string; sessionId: string }> {
  const tokenHash = sha256(token);
  const session = await prisma.session.findUnique({ where: { tokenHash } });
  if (!session || session.revokedAt || session.expiresAt < new Date()) {
    throw new ApiError(401, "unauthorized", "Session invalid or expired");
  }
  const user = await prisma.user.findUnique({
    where: { id: session.userId },
    select: { deletedAt: true, suspendedAt: true },
  });
  if (!user || user.deletedAt || user.suspendedAt) {
    throw new ApiError(401, "unauthorized", "Account unavailable");
  }

  // Sliding last-active update (fire and forget)
  const lastActive = session.lastActiveAt.getTime();
  if (Date.now() - lastActive > 60_000) {
    prisma.session
      .update({ where: { id: session.id }, data: { lastActiveAt: new Date() } })
      .catch(() => {});
  }
  return { userId: session.userId, sessionId: session.id };
}

export async function revokeSession(sessionId: string, userId?: string): Promise<boolean> {
  const where = userId ? { id: sessionId, userId } : { id: sessionId };
  const res = await prisma.session.updateMany({
    where: { ...where, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return res.count > 0;
}

export async function revokeAllSessions(userId: string, exceptSessionId?: string): Promise<number> {
  const res = await prisma.session.updateMany({
    where: { userId, revokedAt: null, ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}) },
    data: { revokedAt: new Date() },
  });
  return res.count;
}

/** Throw 403 unless the authenticated user is an active SUPER_ADMIN. */
export async function assertSuperAdmin(userId: string): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: true, deletedAt: true, suspendedAt: true },
  });
  if (!user || user.deletedAt || user.suspendedAt) {
    throw new ApiError(401, "unauthorized", "Account unavailable");
  }
  if (user.role !== "SUPER_ADMIN") {
    throw new ApiError(403, "forbidden", "Super admin access required");
  }
}

/** Session rotation: revoke the old session and issue a fresh one. */
export async function rotateSession(
  oldSessionId: string | undefined,
  userId: string,
  meta: { deviceName?: string; userAgent?: string; ip?: string }
): Promise<CreatedSession> {
  if (oldSessionId) await revokeSession(oldSessionId, userId);
  return createSession(userId, { ...meta, mfaSatisfied: false });
}
