import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/server/security/api";
import { prisma } from "@/server/db";
import { revokeAllSessions } from "@/server/auth/session";
import { audit } from "@/server/audit";
import { getHub } from "@/server/realtime";
import { jsonInput, parseJsonObject } from "@/server/json";
import {
  MOTION_CATEGORIES,
  MOTION_FEATURES,
  MOTION_MODES,
  MOTION_PREFERENCES_VERSION,
  mergeMotionPreferences,
  sanitizeMotionPreferences,
} from "@/shared/motion/motion-config";

const motionOverrideSchema = z.enum(["inherit", "on", "off"]);
const allMotionFeatures = new Set<string>([
  ...MOTION_FEATURES.messaging,
  ...MOTION_FEATURES.navigation,
  ...MOTION_FEATURES.interface,
  ...MOTION_FEATURES.decorative,
  ...MOTION_FEATURES.media,
  ...MOTION_FEATURES.ai,
]);
const allMotionCategories = new Set<string>(MOTION_CATEGORIES);

const motionSchema = z.object({
  version: z.literal(MOTION_PREFERENCES_VERSION).optional(),
  mode: z.enum(MOTION_MODES).optional(),
  categories: z
    .record(z.string(), motionOverrideSchema)
    .refine((value) => Object.keys(value).every((key) => allMotionCategories.has(key)), {
      message: "Unknown motion category",
    })
    .optional(),
  features: z
    .record(z.string(), motionOverrideSchema)
    .refine((value) => Object.keys(value).every((key) => allMotionFeatures.has(key)), {
      message: "Unknown motion feature",
    })
    .optional(),
});

const appearanceSchema = z.object({
  accent: z.enum(["indigo", "violet", "emerald", "rose", "amber", "sky"]).optional(),
  density: z.enum(["comfortable", "compact"]).optional(),
  fontSize: z.enum(["small", "medium", "large"]).optional(),
});

const privacySchema = z.object({
  lastSeen: z.enum(["everyone", "contacts", "nobody"]).optional(),
  onlineStatus: z.enum(["everyone", "contacts", "nobody"]).optional(),
  profilePhoto: z.enum(["everyone", "contacts", "nobody"]).optional(),
  readReceipts: z.boolean().optional(),
  phoneNumber: z.enum(["everyone", "contacts", "nobody"]).optional(),
});

const timeOfDay = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM (24h)");
const notifSchema = z.object({
  inAppMessages: z.boolean().optional(),
  inAppSecurity: z.boolean().optional(),
  pushEnabled: z.boolean().optional(),
  previewMessages: z.boolean().optional(),
  // Web Push category / behaviour preferences (server-enforced on delivery).
  pushMessages: z.boolean().optional(),
  pushGroups: z.boolean().optional(),
  pushChannels: z.boolean().optional(),
  pushMentions: z.boolean().optional(),
  pushCalls: z.boolean().optional(),
  pushSound: z.boolean().optional(),
  pushPreview: z.boolean().optional(),
  pushPrivatePreview: z.boolean().optional(),
  dndEnabled: z.boolean().optional(),
  dndStart: timeOfDay.optional(),
  dndEnd: timeOfDay.optional(),
});

const prefsSchema = z.object({
  theme: z.enum(["light", "dark", "system"]).optional(),
  locale: z.enum(["en", "fa"]).optional(),
  aiConsent: z.boolean().optional(),
  motion: motionSchema.optional(),
  appearance: appearanceSchema.optional(),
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
    const currentPrefs = parseJsonObject(user.prefsJson);
    const preferences = mergeJson(user.prefsJson, input.preferences);
    // Appearance settings arrive as partial patches; keep existing values.
    if (input.preferences?.appearance) {
      preferences.appearance = {
        ...(isPlainObject(currentPrefs.appearance) ? currentPrefs.appearance : {}),
        ...input.preferences.appearance,
      };
    }
    // Motion preferences: the client always sends the full versioned object
    // (so cleared overrides are truly removed, including after "Reset to
    // defaults"). Unversioned payloads are treated as partial patches and
    // merged. Both paths sanitize so unknown fields never enter the DB.
    if (input.preferences?.motion) {
      const incoming = input.preferences.motion;
      preferences.motion =
        incoming.version === MOTION_PREFERENCES_VERSION
          ? sanitizeMotionPreferences(incoming)
          : mergeMotionPreferences(sanitizeMotionPreferences(currentPrefs.motion), incoming);
    }

    await prisma.user.update({
      where: { id: auth!.userId },
      data: {
        privacyJson: jsonInput(privacy),
        notifJson: jsonInput(notifications),
        prefsJson: jsonInput(preferences),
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

function mergeJson(existing: unknown, patch: Record<string, unknown> | undefined): Record<string, unknown> {
  return { ...parseJsonObject(existing), ...(patch ?? {}) };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
