import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/server/security/api";
import { prisma } from "@/server/db";
import { revokeAllSessions, revokeSession } from "@/server/auth/session";
import { audit } from "@/server/audit";
import { getHub } from "@/server/realtime";

/** List active sessions (device management). */
export const GET = withApi(
  async ({ auth }) => {
    const sessions = await prisma.session.findMany({
      where: { userId: auth!.userId, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { lastActiveAt: "desc" },
      select: { id: true, deviceName: true, userAgent: true, ip: true, createdAt: true, lastActiveAt: true },
    });
    return NextResponse.json({
      sessions: sessions.map((s) => ({ ...s, current: s.id === auth!.sessionId })),
    });
  },
  { auth: true }
);

const revokeSchema = z.object({
  sessionId: z.string().cuid().optional(),
  all: z.boolean().optional(),
});

/** Revoke one session or all others. */
export const POST = withApi(
  async ({ auth, body, ip }) => {
    if (body!.all) {
      const count = await revokeAllSessions(auth!.userId, auth!.sessionId);
      // Force-close sockets bound to the revoked sessions, keeping the caller's.
      getHub()?.closeUserSockets(auth!.userId, auth!.sessionId);
      await audit(auth!.userId, "SESSIONS_REVOKED_ALL", { ip, meta: { count } });
      return NextResponse.json({ revoked: count });
    }
    if (body!.sessionId) {
      const ok = await revokeSession(body!.sessionId, auth!.userId);
      if (ok) {
        // Force-close sockets bound to the revoked session.
        getHub()?.closeSessionSockets(body!.sessionId);
      }
      await audit(auth!.userId, "SESSION_REVOKED", { ip, targetId: body!.sessionId });
      return NextResponse.json({ revoked: ok ? 1 : 0 });
    }
    return NextResponse.json({ error: { code: "bad_request", message: "Provide sessionId or all=true" } }, { status: 400 });
  },
  { auth: true, body: revokeSchema }
);
