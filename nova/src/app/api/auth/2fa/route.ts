import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/server/security/api";
import { prisma } from "@/server/db";
import { jsonInput } from "@/server/json";
import { generateTotpSecret, totpUri, verifyTotp, generateRecoveryCodes, hashRecoveryCode } from "@/server/auth/totp";
import { encryptField } from "@/server/security/crypto";
import { audit } from "@/server/audit";

/** 2FA status. */
export const GET = withApi(
  async ({ auth }) => {
    const twoFa = await prisma.twoFactorSecret.findUnique({
      where: { userId: auth!.userId },
      select: { enabled: true },
    });
    return NextResponse.json({ enabled: twoFa?.enabled ?? false });
  },
  { auth: true }
);

/** Start enrollment: returns a fresh secret + otpauth URI (not yet enabled). */
export const POST = withApi(
  async ({ auth }) => {
    const user = await prisma.user.findUnique({
      where: { id: auth!.userId },
      select: { email: true, passwordHash: true },
    });
    if (!user?.passwordHash) {
      return NextResponse.json({ error: { code: "bad_request", message: "Set a password before enabling 2FA" } }, { status: 400 });
    }
    const existing = await prisma.twoFactorSecret.findUnique({
      where: { userId: auth!.userId },
      select: { enabled: true },
    });
    if (existing?.enabled) {
      return NextResponse.json(
        { error: { code: "already_enabled", message: "Two-factor authentication is already enabled. Disable it first." } },
        { status: 409 }
      );
    }
    const secret = generateTotpSecret();
    await prisma.twoFactorSecret.upsert({
      where: { userId: auth!.userId },
      update: { encryptedData: encryptField(secret), enabled: false },
      create: { userId: auth!.userId, encryptedData: encryptField(secret), enabled: false },
    });
    return NextResponse.json({
      secret,
      uri: totpUri(user.email, secret),
      enabled: false,
    });
  },
  { auth: true, rateLimit: "defaultApi" }
);

const confirmSchema = z.object({ totp: z.string().regex(/^\d{6}$/) });

/** Confirm enrollment with a valid code → enable + issue recovery codes. */
export const PUT = withApi(
  async ({ auth, body, ip }) => {
    const twoFa = await prisma.twoFactorSecret.findUnique({ where: { userId: auth!.userId } });
    if (!twoFa) {
      return NextResponse.json({ error: { code: "bad_request", message: "Start enrollment first" } }, { status: 400 });
    }
    if (twoFa.enabled) {
      return NextResponse.json(
        { error: { code: "already_enabled", message: "Two-factor authentication is already enabled. Disable it first." } },
        { status: 409 }
      );
    }
    if (!verifyTotp(twoFa.encryptedData, body!.totp)) {
      return NextResponse.json({ error: { code: "invalid_code", message: "Invalid code" } }, { status: 400 });
    }
    const { plain, hashed } = generateRecoveryCodes();
    await prisma.twoFactorSecret.update({
      where: { userId: auth!.userId },
      data: { enabled: true, recoveryJson: jsonInput(hashed) },
    });
    await audit(auth!.userId, "2FA_ENABLED", { ip });
    return NextResponse.json({ enabled: true, recoveryCodes: plain });
  },
  { auth: true, body: confirmSchema }
);

const disableSchema = z.object({ totp: z.string().regex(/^\d{6}$/) });

/** Disable 2FA (requires a valid code). */
export const DELETE = withApi(
  async ({ auth, body, ip }) => {
    const twoFa = await prisma.twoFactorSecret.findUnique({ where: { userId: auth!.userId } });
    if (!twoFa || !twoFa.enabled || !verifyTotp(twoFa.encryptedData, body!.totp)) {
      return NextResponse.json({ error: { code: "invalid_code", message: "Invalid code" } }, { status: 400 });
    }
    await prisma.twoFactorSecret.delete({ where: { userId: auth!.userId } });
    await audit(auth!.userId, "2FA_DISABLED", { ip });
    return NextResponse.json({ enabled: false });
  },
  { auth: true, body: disableSchema }
);

void hashRecoveryCode;
