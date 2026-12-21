import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/server/security/api";
import { prisma } from "@/server/db";
import { issueVerificationToken, sendEmail } from "@/server/auth/email";
import { audit } from "@/server/audit";

const schema = z.object({ email: z.string().email().max(254).toLowerCase() });

/**
 * Request a password reset. Uniform response — never reveals whether the
 * account exists. Reset tokens are single-use with a 1h TTL.
 */
export const POST = withApi(
  async ({ body, ip }) => {
    const user = await prisma.user.findUnique({
      where: { email: body!.email },
      select: { id: true, email: true },
    });
    if (user) {
      const token = await issueVerificationToken(body!.email, "PASSWORD_RESET", 3600 * 1000);
      await sendEmail({
        to: body!.email,
        subject: "Reset your Nova password",
        text: `Reset your password (link expires in 1 hour): ${process.env.APP_URL}/reset-password?token=${token}`,
      }).catch((err) => {
        console.error(
          JSON.stringify({
            level: "warn",
            msg: "password_reset_email_failed",
            userId: user.id,
            err: err instanceof Error ? err.message : String(err),
          })
        );
      });
      await audit(user.id, "PASSWORD_RESET_REQUESTED", { ip });
    }
    return NextResponse.json({
      ok: true,
      message: "If an account exists for this address, a reset link has been sent.",
    });
  },
  { body: schema, rateLimit: "passwordReset" }
);
