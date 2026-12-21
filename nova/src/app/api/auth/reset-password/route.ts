import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/server/security/api";
import { prisma } from "@/server/db";
import { consumeVerificationToken } from "@/server/auth/email";
import { hashPassword, passwordStrengthIssues } from "@/server/auth/password";
import { revokeAllSessions } from "@/server/auth/session";
import { audit } from "@/server/audit";
import { getHub } from "@/server/realtime";

const schema = z.object({
  token: z.string().min(10).max(200),
  password: z.string().min(10).max(128),
});

export const POST = withApi(
  async ({ body, ip }) => {
    const issues = passwordStrengthIssues(body!.password);
    if (issues.length > 0) {
      return NextResponse.json({ error: { code: "weak_password", message: issues.join("; ") } }, { status: 400 });
    }
    const identifier = await consumeVerificationToken(body!.token, "PASSWORD_RESET");
    if (!identifier) {
      return NextResponse.json({ error: { code: "invalid_token", message: "Reset link is invalid or expired" } }, { status: 400 });
    }
    const user = await prisma.user.findUnique({ where: { email: identifier }, select: { id: true } });
    if (!user) {
      return NextResponse.json({ error: { code: "invalid_token", message: "Reset link is invalid or expired" } }, { status: 400 });
    }
    await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash: await hashPassword(body!.password) },
    });
    // Password change invalidates every existing session and socket.
    await revokeAllSessions(user.id);
    getHub()?.closeUserSockets(user.id);
    await audit(user.id, "PASSWORD_RESET_COMPLETED", { ip });
    return NextResponse.json({ ok: true });
  },
  { body: schema, rateLimit: "passwordReset" }
);
