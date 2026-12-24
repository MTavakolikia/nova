import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/server/security/api";
import { prisma } from "@/server/db";

/** Current user profile. */
export const GET = withApi(
  async ({ auth }) => {
    const user = await prisma.user.findUnique({
      where: { id: auth!.userId },
      select: {
        id: true, email: true, username: true, displayName: true, bio: true,
        avatarFileId: true, statusText: true, emailVerified: true, role: true,
        privacyJson: true, notifJson: true, prefsJson: true, createdAt: true,
        twoFactor: { select: { enabled: true } },
      },
    });
    if (!user) return NextResponse.json({ error: { code: "unauthorized" } }, { status: 401 });
    return NextResponse.json({
      user: {
        ...user,
        emailVerified: user.emailVerified !== null,
        twoFactorEnabled: user.twoFactor?.enabled ?? false,
        privacy: safeJson(user.privacyJson),
        notifications: safeJson(user.notifJson),
        preferences: safeJson(user.prefsJson),
        privacyJson: undefined,
        notifJson: undefined,
        prefsJson: undefined,
      },
    });
  },
  { auth: true, userRateLimit: "defaultApi" }
);

const patchSchema = z.object({
  displayName: z.string().min(1).max(60).optional(),
  bio: z.string().max(300).optional(),
  statusText: z.string().max(120).optional(),
  username: z
    .string()
    .min(3)
    .max(32)
    .regex(/^[a-zA-Z0-9_]+$/)
    .optional(),
  avatarFileId: z.string().cuid().optional(),
});

export const PATCH = withApi(
  async ({ auth, body }) => {
    const input = body!;
    if (input.username) {
      const taken = await prisma.user.findFirst({
        where: { username: input.username.toLowerCase(), id: { not: auth!.userId } },
        select: { id: true },
      });
      if (taken) return NextResponse.json({ error: { code: "username_taken", message: "That username is not available" } }, { status: 409 });
    }
    if (input.avatarFileId) {
      const file = await prisma.fileAsset.findFirst({
        where: { id: input.avatarFileId, ownerId: auth!.userId, deletedAt: null },
        select: { id: true },
      });
      if (!file) return NextResponse.json({ error: { code: "bad_request", message: "Invalid avatar file" } }, { status: 400 });
    }
    let user;
    try {
      user = await prisma.user.update({
        where: { id: auth!.userId },
        data: {
          ...(input.displayName ? { displayName: input.displayName } : {}),
          ...(input.bio !== undefined ? { bio: input.bio } : {}),
          ...(input.statusText !== undefined ? { statusText: input.statusText } : {}),
          ...(input.username ? { username: input.username.toLowerCase() } : {}),
          ...(input.avatarFileId ? { avatarFileId: input.avatarFileId } : {}),
        },
        select: { id: true, username: true, displayName: true, bio: true, statusText: true, avatarFileId: true },
      });
    } catch (err) {
      // Concurrent username claim: report the same uniform conflict as the
      // pre-check above instead of leaking a 500.
      if ((err as { code?: string } | null)?.code === "P2002") {
        return NextResponse.json(
          { error: { code: "username_taken", message: "That username is not available" } },
          { status: 409 }
        );
      }
      throw err;
    }
    return NextResponse.json({ user });
  },
  { auth: true, body: patchSchema }
);

function safeJson(json: string): unknown {
  try {
    return JSON.parse(json || "{}");
  } catch {
    return {};
  }
}
