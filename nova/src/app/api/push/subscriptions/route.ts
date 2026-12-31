import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi, ApiError } from "@/server/security/api";
import { prisma } from "@/server/db";
import { cleanupPushSubscriptions } from "@/server/services/push";

function base64UrlDecodedLength(value: string): number {
  if (!/^[A-Za-z0-9_-]+={0,2}$/.test(value)) return -1;
  try {
    return Buffer.from(value, "base64url").length;
  } catch {
    return -1;
  }
}

function metadata(row: {
  id: string; deviceId: string; platform: string; browser: string; userAgent: string;
  createdAt: Date; updatedAt: Date; lastDeliveryAt: Date | null; lastFailureAt: Date | null;
  failureCount: number; expiresAt: Date | null; disabledAt: Date | null;
}) {
  // Endpoint and encryption keys are intentionally omitted: the endpoint is a
  // capability URL and the keys are per-device secrets.
  return {
    id: row.id,
    deviceId: row.deviceId,
    platform: row.platform,
    browser: row.browser,
    userAgent: row.userAgent.slice(0, 120),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    lastDeliveryAt: row.lastDeliveryAt?.toISOString() ?? null,
    lastFailureAt: row.lastFailureAt?.toISOString() ?? null,
    failureCount: row.failureCount,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    disabledAt: row.disabledAt?.toISOString() ?? null,
  };
}

/** GET /api/push/subscriptions — the caller's registered devices (metadata only). */
export const GET = withApi(
  async ({ auth }) => {
    await cleanupPushSubscriptions().catch(() => 0);
    const rows = await prisma.pushSubscription.findMany({
      where: { userId: auth!.userId, disabledAt: null },
      orderBy: { updatedAt: "desc" },
      take: 50,
    });
    return NextResponse.json({ subscriptions: rows.map(metadata) });
  },
  { auth: true, userRateLimit: "defaultApi" }
);

const subscribeSchema = z.object({
  endpoint: z.string().url().max(2048).refine((u) => u.startsWith("https://"), "Endpoint must use HTTPS"),
  keys: z.object({
    p256dh: z.string().min(40).max(200),
    auth: z.string().min(12).max(100),
  }),
  previousEndpoint: z.string().url().max(2048).optional(),
  deviceId: z.string().trim().min(1).max(120).optional(),
  platform: z.enum(["android", "ios", "desktop", "unknown"]).optional(),
  browser: z.enum(["chrome", "edge", "firefox", "safari", "opera", "samsung", "unknown"]).optional(),
  userAgent: z.string().max(400).optional(),
  expirationTime: z.number().nullable().optional(),
});

/** POST /api/push/subscriptions — register/refresh one browser push endpoint. */
export const POST = withApi(
  async ({ auth, body }) => {
    const input = body!;
    if (base64UrlDecodedLength(input.keys.p256dh) !== 65) {
      throw new ApiError(400, "bad_request", "Invalid p256dh key");
    }
    const authLen = base64UrlDecodedLength(input.keys.auth);
    if (authLen < 12 || authLen > 64) {
      throw new ApiError(400, "bad_request", "Invalid auth secret");
    }
    const now = new Date();
    const expiresAt =
      typeof input.expirationTime === "number" && input.expirationTime > 0
        ? new Date(Math.max(now.getTime(), input.expirationTime - 60 * 60 * 1000))
        : null;
    const deviceId = input.deviceId?.trim() || "unknown-device";
    const data = {
      userId: auth!.userId,
      p256dh: input.keys.p256dh,
      authSecret: input.keys.auth,
      keysJson: {},
      deviceId,
      platform: input.platform ?? "unknown",
      browser: input.browser ?? "unknown",
      userAgent: (input.userAgent ?? "").slice(0, 400),
      expiresAt,
      disabledAt: null,
      failureCount: 0,
      lastFailureAt: null,
    };
    const saved = await prisma.pushSubscription.upsert({
      where: { endpoint: input.endpoint },
      create: { endpoint: input.endpoint, ...data },
      update: data,
    });
    if (input.previousEndpoint && input.previousEndpoint !== input.endpoint) {
      await prisma.pushSubscription.deleteMany({
        where: { endpoint: input.previousEndpoint, userId: auth!.userId },
      });
    }
    // Cap the number of active endpoints per account (keep the newest 20).
    const all = await prisma.pushSubscription.findMany({
      where: { userId: auth!.userId },
      orderBy: { updatedAt: "desc" },
      select: { id: true },
    });
    if (all.length > 20) {
      await prisma.pushSubscription.deleteMany({
        where: { id: { in: all.slice(20).map((row) => row.id) } },
      });
    }
    return NextResponse.json({ subscription: metadata(saved) }, { status: 201 });
  },
  { auth: true, body: subscribeSchema, rateLimit: "pushSubscribe", userRateLimit: "pushSubscribe" }
);

const deleteSchema = z
  .object({
    id: z.string().cuid().optional(),
    endpoint: z.string().url().max(2048).optional(),
  })
  .refine((v) => Boolean(v.id || v.endpoint), { message: "Subscription id or endpoint required" });

/** DELETE /api/push/subscriptions — unregister one of the caller's own endpoints. */
export const DELETE = withApi(
  async ({ auth, body }) => {
    const input = body!;
    const result = await prisma.pushSubscription.deleteMany({
      where: {
        userId: auth!.userId,
        ...(input.id ? { id: input.id } : {}),
        ...(input.endpoint ? { endpoint: input.endpoint } : {}),
      },
    });
    return NextResponse.json({ ok: true, removed: result.count });
  },
  { auth: true, body: deleteSchema, userRateLimit: "pushSubscribe" }
);
