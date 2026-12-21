import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/server/security/api";
import { prisma } from "@/server/db";
import { hashPassword, passwordStrengthIssues } from "@/server/auth/password";
import { createSession, setSessionCookie } from "@/server/auth/session";
import { issueVerificationToken, sendEmail } from "@/server/auth/email";
import { audit } from "@/server/audit";
import { ensureSavedConversation } from "@/server/services/conversations";

const registerSchema = z.object({
  email: z.string().email().max(254).toLowerCase(),
  username: z
    .string()
    .min(3)
    .max(32)
    .regex(/^[a-zA-Z0-9_]+$/, "Username may only contain letters, digits and underscores"),
  displayName: z.string().min(1).max(60),
  password: z.string().min(10).max(128),
});

const GENERIC_FAILURE = {
  error: { code: "registration_failed", message: "Registration could not be completed with those details." },
} as const;

function isUniqueViolation(err: unknown): boolean {
  return (err as { code?: string } | null)?.code === "P2002";
}

/**
 * Registration. Responses are deliberately uniform for unavailable
 * email/username cases to prevent user enumeration; the account is created
 * but unverified.
 */
export const POST = withApi(
  async ({ body, req, ip }) => {
    const input = body!;
    const issues = passwordStrengthIssues(input.password);
    if (issues.length > 0) {
      return NextResponse.json({ error: { code: "weak_password", message: issues.join("; ") } }, { status: 400 });
    }

    const [existingEmail, existingUsername] = await Promise.all([
      prisma.user.findUnique({ where: { email: input.email }, select: { id: true } }),
      prisma.user.findUnique({ where: { username: input.username.toLowerCase() }, select: { id: true } }),
    ]);
    if (existingEmail || existingUsername) {
      return NextResponse.json(GENERIC_FAILURE, { status: 400 });
    }

    const passwordHash = await hashPassword(input.password);
    let user: { id: string; email: string; username: string; displayName: string };
    try {
      user = await prisma.user.create({
        data: {
          email: input.email,
          username: input.username.toLowerCase(),
          displayName: input.displayName,
          passwordHash,
        },
        select: { id: true, email: true, username: true, displayName: true },
      });
    } catch (err) {
      // Unique-constraint race (concurrent registration) is reported uniformly.
      if (isUniqueViolation(err)) return NextResponse.json(GENERIC_FAILURE, { status: 400 });
      throw err;
    }

    await ensureSavedConversation(user.id);
    await prisma.userAISettings.create({ data: { userId: user.id } }).catch(() => {});

    const token = await issueVerificationToken(user.email, "EMAIL_VERIFY");
    await sendEmail({
      to: user.email,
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

    const session = await createSession(user.id, {
      deviceName: "Web browser",
      userAgent: req.headers.get("user-agent") ?? "",
      ip,
    });
    await audit(user.id, "REGISTER", { ip, userAgent: req.headers.get("user-agent") ?? undefined });

    const res = NextResponse.json({
      user: { id: user.id, email: user.email, username: user.username, displayName: user.displayName, emailVerified: false },
      needsEmailVerification: true,
    });
    setSessionCookie(res, session.token);
    return res;
  },
  { body: registerSchema, rateLimit: "register" }
);
