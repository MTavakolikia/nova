import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/server/security/api";
import { prisma } from "@/server/db";
import { consumeVerificationToken } from "@/server/auth/email";
import { audit } from "@/server/audit";

const schema = z.object({ token: z.string().min(10).max(200) });

export const POST = withApi(
  async ({ body }) => {
    const identifier = await consumeVerificationToken(body!.token, "EMAIL_VERIFY");
    // Uniform response regardless of token validity (no enumeration).
    if (identifier) {
      const user = await prisma.user.findUnique({ where: { email: identifier }, select: { id: true } });
      if (user) {
        await prisma.user.update({ where: { id: user.id }, data: { emailVerified: new Date() } });
        await audit(user.id, "EMAIL_VERIFIED", {});
      }
    }
    // Uniform response regardless of token validity (no enumeration).
    return NextResponse.json({ ok: true });
  },
  { body: schema, rateLimit: "emailVerify" }
);
