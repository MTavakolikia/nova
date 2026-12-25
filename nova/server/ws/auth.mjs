import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { getRuntimeDatabaseUrl } from "../runtime-config.mjs";

const globalForPrisma = globalThis;

/**
 * Share the single PrismaClient across the custom Node server (WebSocket hub,
 * super-admin bootstrap) and Next.js route handlers in the same process.
 */
if (!globalForPrisma.__novaPrismaClient) {
  globalForPrisma.__novaPrismaClient = new PrismaClient({
    datasourceUrl: getRuntimeDatabaseUrl(process.env.DATABASE_URL),
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
    errorFormat: "minimal",
  });
}

export const prisma = globalForPrisma.__novaPrismaClient;

export function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

export function safeEqual(a, b) {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

export function newToken(bytes = 32) {
  return randomBytes(bytes).toString("base64url");
}

/**
 * Authenticate an HTTP upgrade request by session cookie.
 * Returns { userId, sessionId, user } or null. Raw token is hashed and looked
 * up — the database never stores plaintext session tokens.
 */
export async function authenticateUpgrade(req) {
  const cookieHeader = req.headers.cookie ?? "";
  const cookies = Object.fromEntries(
    cookieHeader
      .split(";")
      .map((c) => c.trim())
      .filter(Boolean)
      .map((c) => {
        const idx = c.indexOf("=");
        return [c.slice(0, idx), decodeURIComponent(c.slice(idx + 1))];
      })
  );
  const token = cookies["nova_session"];
  if (!token) return null;
  const tokenHash = sha256(token);
  const session = await prisma.session.findUnique({
    where: { tokenHash },
    include: { user: true },
  });
  if (!session || session.revokedAt || session.expiresAt < new Date()) return null;
  if (session.user.deletedAt || session.user.suspendedAt) return null;
  return { userId: session.userId, sessionId: session.id, user: session.user };
}
