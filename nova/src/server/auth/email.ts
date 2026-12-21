import nodemailer from "nodemailer";
import { prisma } from "@/server/db";

/**
 * Email transport boundary.
 *
 * - SMTP_HOST set: mail is delivered via SMTP using nodemailer.
 * - SMTP_HOST unset in development/test: the dev transport logs the message
 *   (including action links) to the server log so flows remain testable.
 * - SMTP_HOST unset in production: refuse to fake delivery — fail loudly.
 */
export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}

export async function sendEmail(msg: EmailMessage): Promise<{ delivered: boolean; transport: string }> {
  const host = process.env.SMTP_HOST?.trim();
  if (!host) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("Email transport is not configured: SMTP_HOST is required in production");
    }
    if (process.env.NODE_ENV !== "test") {
      console.log(JSON.stringify({ level: "info", msg: "dev_email_transport", to: msg.to, subject: msg.subject, text: msg.text }));
    }
    return { delivered: true, transport: "dev" };
  }

  const port = Number(process.env.SMTP_PORT || 587);
  const user = process.env.SMTP_USER?.trim();
  const transporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    ...(user ? { auth: { user, pass: process.env.SMTP_PASSWORD ?? "" } } : {}),
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });

  try {
    await transporter.sendMail({
      from: process.env.EMAIL_FROM || "Nova <no-reply@nova.local>",
      to: msg.to,
      subject: msg.subject,
      text: msg.text,
    });
    return { delivered: true, transport: "smtp" };
  } catch {
    // Never leak SMTP credentials or message contents in error output.
    throw new Error("Email delivery failed");
  } finally {
    transporter.close();
  }
}

/**
 * Verification tokens: raw token returned to caller (for the dev transport /
 * email link), only its hash is stored. Single-use, time-limited.
 */
export async function issueVerificationToken(
  identifier: string,
  type: "EMAIL_VERIFY" | "PASSWORD_RESET",
  ttlMs = 24 * 3600 * 1000
): Promise<string> {
  const { randomBytes } = await import("node:crypto");
  const token = randomBytes(32).toString("base64url");
  const { sha256 } = await import("@/server/auth/session");
  await prisma.verificationToken.create({
    data: {
      identifier: identifier.toLowerCase(),
      tokenHash: sha256(token),
      type,
      expiresAt: new Date(Date.now() + ttlMs),
    },
  });
  return token;
}

/**
 * Atomically consume a single-use token. The conditional update guarantees
 * that concurrent requests presenting the same token cannot both succeed.
 */
export async function consumeVerificationToken(
  token: string,
  type: "EMAIL_VERIFY" | "PASSWORD_RESET"
): Promise<string | null> {
  const { sha256 } = await import("@/server/auth/session");
  const tokenHash = sha256(token);
  const consumed = await prisma.verificationToken.updateMany({
    where: { tokenHash, type, usedAt: null, expiresAt: { gt: new Date() } },
    data: { usedAt: new Date() },
  });
  if (consumed.count === 0) return null;
  const record = await prisma.verificationToken.findUnique({
    where: { tokenHash },
    select: { identifier: true },
  });
  return record?.identifier ?? null;
}
