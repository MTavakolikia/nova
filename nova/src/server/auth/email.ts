import { prisma } from "@/server/db";

/**
 * Email transport boundary.
 *
 * In this sandbox there is no SMTP server. The DEV transport prints the
 * action link to the server log so flows remain fully testable. Production
 * deployments set SMTP_HOST/SMTP_PORT/SMTP_USER/SMTP_PASSWORD and the SMTP
 * transport is used (nodemailer or a provider API can be wired here without
 * touching call sites).
 */
export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}

export async function sendEmail(msg: EmailMessage): Promise<{ delivered: boolean; transport: string }> {
  const host = process.env.SMTP_HOST;
  if (!host) {
    // Dev transport — visible in `npm run dev` output only.
    console.log(JSON.stringify({ level: "info", msg: "dev_email_transport", to: msg.to, subject: msg.subject, text: msg.text }));
    return { delivered: true, transport: "dev" };
  }
  // Production SMTP boundary: implement with nodemailer when SMTP_HOST is set.
  // Until configured, refuse to fake delivery.
  throw new Error(
    "SMTP_HOST is configured but the SMTP transport is not wired in this environment. Use the dev transport in development or integrate nodemailer in production (see docs/deployment.md § Email)."
  );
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

export async function consumeVerificationToken(
  token: string,
  type: "EMAIL_VERIFY" | "PASSWORD_RESET"
): Promise<string | null> {
  const { sha256 } = await import("@/server/auth/session");
  const record = await prisma.verificationToken.findUnique({
    where: { tokenHash: sha256(token) },
  });
  if (!record || record.type !== type || record.usedAt || record.expiresAt < new Date()) {
    return null;
  }
  await prisma.verificationToken.update({
    where: { id: record.id },
    data: { usedAt: new Date() },
  });
  return record.identifier;
}
