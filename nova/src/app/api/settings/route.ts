import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/server/security/api";
import { prisma } from "@/server/db";
import { revokeAllSessions } from "@/server/auth/session";
import { audit } from "@/server/audit";
import { getHub } from "@/server/realtime";

const privacySchema = z.object({
  lastSeen: z.enum(["everyone", "contacts", "nobody"]).optional(),
  onlineStatus: z.enum(["everyone", "contacts", "nobody"]).optional(),
  profilePhoto: z.enum(["everyone", "contacts", "nobody"]).optional(),
  readReceipts: z.boolean().optional(),
  phoneNumber: z.enum(["everyone", "contacts", "nobody"]).optional(),
});

const notifSchema = z.object({
  inAppMessages: z.boolean().optional(),
  inAppSecurity: z.boolean().optional(),
  pushEnabled: z.boolean().optional(),
  previewMessages: z.boolean().optional(),
});

const prefsSchema = z.object({
  theme: z.enum(["light", "dark", "system"]).optional(),
  locale: z.enum(["en", "fa"]).optional(),
  aiConsent: z.boolean().optional(),
});

const patchSchema = z.object({
  privacy: privacySchema.optional(),
  notifications: notifSchema.optional(),
  preferences: prefsSchema.optional(),
});

/**
 * PATCH /api/settings — privacy, notification and appearance settings.
 * Privacy semantics are enforced where data is served: last-seen/online via
 * presence events, profile photo via avatar resolution, read receipts via
 * receipt emission. See docs/security.md § Privacy.
 */
export const PATCH = withApi(
  async ({ auth, body, ip }) => {
    const input = body!;
    const user = await prisma.user.findUnique({
      where: { id: auth!.userId },
      select: { privacyJson: true, notifJson: true, prefsJson: true },
    });
    if (!user) return NextResponse.json({ error: { code: "unauthorized" } }, { status: 401 });

    const privacy = mergeJson(user.privacyJson, input.privacy);
    const notifications = mergeJson(user.notifJson, input.notifications);
    const preferences = mergeJson(user.prefsJson, input.preferences);

    await prisma.user.update({
      where: { id: auth!.userId },
      data: {
        privacyJson: JSON.stringify(privacy),
        notifJson: JSON.stringify(notifications),
        prefsJson: JSON.stringify(preferences),
      },
    });
    await audit(auth!.userId, "SETTINGS_UPDATED", { ip, meta: { sections: Object.keys(input) } });
    if (input.privacy) getHub()?.scheduleBroadcastPresence();
    return NextResponse.json({ privacy, notifications, preferences });
  },
  { auth: true, body: patchSchema }
);

const exportSchema = z.object({ format: z.literal("json") });

/** POST /api/settings — export personal data (GDPR-style data portability). */
export const POST = withApi(
  async ({ auth, ip }) => {
    await audit(auth!.userId, "DATA_EXPORT", { ip });
    const userId = auth!.userId;
    const [user, memberships, messages, contacts, aiUsage, aiMessages] = await Promise.all([
      prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, email: true, username: true, displayName: true, bio: true, createdAt: true },
      }),
      prisma.conversationMember.findMany({ where: { userId } }),
      prisma.message.findMany({
        where: { senderId: userId, deletedAt: null },
        select: { id: true, conversationId: true, content: true, type: true, createdAt: true },
        take: 5000,
        orderBy: { seq: "desc" },
      }),
      prisma.contact.findMany({ where: { ownerId: userId }, select: { contactId: true, createdAt: true } }),
      prisma.aIUsage.findMany({ where: { userId }, select: { provider: true, model: true, tokensIn: true, tokensOut: true, createdAt: true } }),
      prisma.aIMessage.findMany({
        where: { conversation: { userId } },
        select: { role: true, content: true, createdAt: true },
        take: 2000,
        orderBy: { createdAt: "desc" },
      }),
    ]);
    // Note: account export intentionally excludes other people's message
    // content beyond what the user sent, and excludes credentials entirely.
    return NextResponse.json({ user, memberships, messages, contacts, aiUsage, aiMessages, exportedAt: new Date().toISOString() });
  },
  { auth: true, body: exportSchema }
);

const deleteSchema = z.object({ password: z.string().min(1).max(128), confirm: z.literal("DELETE") });

/** DELETE /api/settings — account deletion (soft delete + session wipe). */
export const DELETE = withApi(
  async ({ auth, body, ip }) => {
    const user = await prisma.user.findUnique({ where: { id: auth!.userId }, select: { passwordHash: true, username: true } });
    if (!user?.passwordHash) {
      return NextResponse.json({ error: { code: "bad_request", message: "Password required" } }, { status: 400 });
    }
    const { verifyPassword } = await import("@/server/auth/password");
    if (!(await verifyPassword(user.passwordHash, body!.password))) {
      return NextResponse.json({ error: { code: "invalid_credentials", message: "Invalid password" } }, { status: 401 });
    }
    await prisma.user.update({
      where: { id: auth!.userId },
      data: {
        deletedAt: new Date(),
        // PII minimization on deletion
        email: `deleted+${auth!.userId}@nova.invalid`,
        username: `deleted_${auth!.userId.slice(-8)}`,
        displayName: "Deleted account",
        bio: "",
        statusText: "",
        avatarFileId: null,
        passwordHash: null,
      },
    });
    await revokeAllSessions(auth!.userId);
    getHub()?.closeUserSockets(auth!.userId);
    await audit(null, "ACCOUNT_DELETED", { ip, targetId: auth!.userId, targetType: "user" });
    return NextResponse.json({ ok: true });
  },
  { auth: true, body: deleteSchema }
);

function mergeJson(existing: string, patch: Record<string, unknown> | undefined): Record<string, unknown> {
  let base: Record<string, unknown> = {};
  try {
    base = JSON.parse(existing || "{}");
  } catch { /* keep {} */ }
  return { ...base, ...(patch ?? {}) };
}
