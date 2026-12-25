import * as OTPAuth from "otpauth";
import { createHash, randomBytes } from "node:crypto";
import { encryptField, decryptField } from "@/server/security/crypto";
import { prisma } from "@/server/db";
import { jsonInput, parseJsonArray } from "@/server/json";

/**
 * TOTP two-factor authentication (RFC 6238) via the audited `otpauth` library.
 * Secrets are encrypted at rest (AES-256-GCM). Recovery codes are stored
 * hashed (SHA-256, each single-use).
 */
export function generateTotpSecret(): string {
  return new OTPAuth.Secret({ size: 20 }).base32;
}

export function totpUri(email: string, secret: string): string {
  const totp = new OTPAuth.TOTP({
    issuer: "Nova",
    label: email,
    algorithm: "SHA1",
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(secret),
  });
  return totp.toString();
}

export function verifyTotp(encryptedSecret: string, token: string): boolean {
  const secret = decryptField(encryptedSecret);
  const totp = new OTPAuth.TOTP({
    issuer: "Nova",
    label: "nova",
    algorithm: "SHA1",
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(secret),
  });
  // Allow ±1 window for clock drift.
  const delta = totp.validate({ token, window: 1 });
  return delta !== null;
}

export function generateRecoveryCodes(count = 8): { plain: string[]; hashed: string[] } {
  const plain: string[] = [];
  const hashed: string[] = [];
  for (let i = 0; i < count; i++) {
    const code = randomBytes(5).toString("hex"); // 10 hex chars
    plain.push(code);
    hashed.push(hashRecoveryCode(code));
  }
  return { plain, hashed };
}

export function hashRecoveryCode(code: string): string {
  return createHash("sha256").update(code.trim().toLowerCase()).digest("hex");
}

export async function consumeRecoveryCode(userId: string, code: string): Promise<boolean> {
  const twoFa = await prisma.twoFactorSecret.findUnique({ where: { userId } });
  if (!twoFa) return false;
  const hashedCodes = parseJsonArray(twoFa.recoveryJson).filter((c): c is string => typeof c === "string");
  const target = hashRecoveryCode(code);
  const idx = hashedCodes.indexOf(target);
  if (idx === -1) return false;
  const remaining = hashedCodes.filter((_, i) => i !== idx);
  await prisma.twoFactorSecret.update({
    where: { userId },
    data: { recoveryJson: jsonInput(remaining) },
  });
  return true;
}
