import { NextResponse } from "next/server";
import { withApi } from "@/server/security/api";
import { revokeSession, clearSessionCookie } from "@/server/auth/session";
import { audit } from "@/server/audit";
import { getHub } from "@/server/realtime";

export const POST = withApi(
  async ({ auth, req, ip }) => {
    if (auth) {
      await revokeSession(auth.sessionId, auth.userId);
      getHub()?.closeSessionSockets(auth.sessionId);
      await audit(auth.userId, "LOGOUT", { ip });
    }
    const res = NextResponse.json({ ok: true });
    clearSessionCookie(res);
    return res;
  },
  { auth: true }
);
