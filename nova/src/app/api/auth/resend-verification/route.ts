import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/server/security/api";
import { prisma } from "@/server/db";
import { issueVerificationToken, sendEmail } from "@/server/auth/email";

const schema = z.object({ email: z.string().email().max(254).toLowerCase() });

/** Re-send the verification email. Uniform response (no enumeration). */
export const POST = withApi(
  async ({ body }) => {
    const user = await prisma.user.findUnique({
      where: { email: body!.email },
      select: { id: true, emailVerified: true },
    });
    if (user && user.emailVerified === null) {
      const token = await issueVerificationToken(body!.email, "EMAIL_VERIFY");
      await sendEmail({
        to: body!.email,
        subject: "Verify your Nova account",
        text: `Verify your email: ${process.env.APP_URL}/verify-email?token=${token}`,
      }).catch((err) => {
        console.error(
          JSON.stringify({
            level: "warn",
            msg: "verification_email_failed",
            userId: user.id,
            err: err instanceof Error ? err.message : String(err),
          })
        );
      });
    }
    return NextResponse.json({
      ok: true,
      message: "If the address needs verification, a link has been sent.",
    });
  },
  { body: schema, rateLimit: "emailVerify" }
);
