import { prisma } from "@/server/db";
import { getEnv } from "@/lib/env";
import { parseJsonObject } from "@/server/json";
import { buildPushRequest, type VapidConfig } from "@/server/push/web-push";

/**
 * Web Push delivery service.
 *
 * Security/privacy invariants:
 * - Subscription secrets (endpoint/p256dh/auth) never leave the server after
 *   registration and are never written to audit logs or stdout.
 * - Delivery is enforced server-side against account preferences: master
 *   push switch, per-category switches, preview privacy, sound and DND.
 * - Expired/gone subscriptions (404/410) are disabled; transient failures are
 *   tracked with failureCount/lastFailureAt without losing the subscription.
 */

export type PushCategory = "message" | "group" | "channel" | "mention" | "call" | "security" | "system";

export interface PushPayloadInput {
  title: string;
  body: string;
  category: PushCategory;
  conversationId?: string;
  messageId?: string;
  tag?: string;
  url?: string;
  /** Explicitly silence sound (still delivered). */
  silent?: boolean;
  /** Allow content preview (title/body) when user prefs permit. */
  allowPreview?: boolean;
  privateConversation?: boolean;
}

export interface PushDeliverySummary {
  configured: boolean;
  attempted: number;
  delivered: number;
  failed: number;
  skipped?: string;
}

export function getVapidConfig(): VapidConfig | null {
  const env = getEnv();
  const publicKey = env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = env.VAPID_PRIVATE_KEY?.trim();
  if (!publicKey || !privateKey) return null;
  const subject =
    env.VAPID_SUBJECT?.trim() ||
    (env.APP_URL.startsWith("mailto:") ? env.APP_URL : `mailto:admin@${safeHost(env.APP_URL)}`);
  return { publicKey, privateKey, subject };
}

function safeHost(url: string): string {
  try {
    return new URL(url).hostname || "localhost";
  } catch {
    return "localhost";
  }
}

export function isPushConfigured(): boolean {
  try {
    return getVapidConfig() !== null;
  } catch {
    return false;
  }
}

function inDndWindow(now: Date, start: string, end: string): boolean {
  const parse = (value: string): number | null => {
    const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
    if (!match) return null;
    return Number(match[1]) * 60 + Number(match[2]);
  };
  const startMin = parse(start);
  const endMin = parse(end);
  if (startMin === null || endMin === null || startMin === endMin) return false;
  const nowMin = now.getUTCHours() * 60 + now.getUTCMinutes();
  if (startMin < endMin) return nowMin >= startMin && nowMin < endMin;
  // Overnight window, e.g. 22:00 → 08:00
  return nowMin >= startMin || nowMin < endMin;
}

export function categoryEnabled(prefs: Record<string, unknown>, category: PushCategory): boolean {
  switch (category) {
    case "message":
      return prefs.pushMessages !== false;
    case "group":
      return prefs.pushGroups !== false;
    case "channel":
      return prefs.pushChannels !== false;
    case "mention":
      return prefs.pushMentions !== false;
    case "call":
      return prefs.pushCalls !== false;
    case "security":
      return prefs.inAppSecurity !== false;
    case "system":
      return true;
  }
}

/** Builds the wire payload respecting user privacy/sound preferences. */
export function buildPushPayload(
  prefs: Record<string, unknown>,
  input: PushPayloadInput,
  now: Date = new Date()
): { payload: Record<string, unknown>; urgency: "very-low" | "low" | "normal" | "high" } | null {
  if (prefs.pushEnabled === false) return null;
  if (!categoryEnabled(prefs, input.category)) return null;
  if (prefs.dndEnabled === true) {
    const start = typeof prefs.dndStart === "string" ? prefs.dndStart : "22:00";
    const end = typeof prefs.dndEnd === "string" ? prefs.dndEnd : "08:00";
    if (inDndWindow(now, start, end)) return null;
  }
  const previewsAllowed = prefs.previewMessages !== false && prefs.pushPreview !== false;
  const showContent =
    previewsAllowed && input.allowPreview !== false && !(input.privateConversation && prefs.pushPrivatePreview !== true);
  const sound = prefs.pushSound !== false && input.silent !== true;
  const title = showContent ? input.title : "Nova";
  const body = showContent ? input.body : "You have a new notification";
  const payload: Record<string, unknown> = {
    title,
    body,
    conversationId: input.conversationId,
    messageId: input.messageId,
    tag: input.tag ?? (input.conversationId ? `conversation-${input.conversationId}` : `nova-${input.category}`),
    url: input.url ?? (input.conversationId ? `/app?chat=${encodeURIComponent(input.conversationId)}` : "/app"),
    sound,
    silent: !sound,
    category: input.category,
    // Service-worker `NotificationOptions` do not use these directly; listed
    // as metadata for diagnostics/debugging without exposing secrets.
    timestamp: now.getTime(),
  };
  return { payload, urgency: sound ? "normal" : "low" };
}

interface DeliveryResult {
  ok: boolean;
  status?: number;
  permanent?: boolean;
}

async function deliverToSubscription(
  sub: { id: string; endpoint: string; p256dh: string; authSecret: string; keysJson: unknown },
  payload: Record<string, unknown>,
  vapid: VapidConfig,
  urgency: "very-low" | "low" | "normal" | "high",
  fetchImpl: typeof fetch
): Promise<DeliveryResult> {
  let keys: { p256dh: string; auth: string } | null = null;
  if (sub.p256dh && sub.authSecret) {
    keys = { p256dh: sub.p256dh, auth: sub.authSecret };
  } else {
    const legacy = parseJsonObject(sub.keysJson);
    const bag = legacy.keys && typeof legacy.keys === "object" ? (legacy.keys as Record<string, unknown>) : legacy;
    if (typeof bag.p256dh === "string" && typeof bag.auth === "string") {
      keys = { p256dh: bag.p256dh, auth: bag.auth };
    }
  }
  if (!keys) return { ok: false, permanent: true, status: 0 };

  let built;
  try {
    built = buildPushRequest({
      subscription: { endpoint: sub.endpoint, p256dh: keys.p256dh, auth: keys.auth },
      payload,
      vapid,
      urgency,
      ttlSeconds: 24 * 60 * 60,
    });
  } catch {
    return { ok: false, permanent: true, status: 0 };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetchImpl(sub.endpoint, {
      method: "POST",
      headers: built.headers,
      body: new Uint8Array(built.body),
      signal: controller.signal,
    });
    if (res.status >= 200 && res.status < 300) {
      return { ok: true, status: res.status };
    }
    if (res.status === 404 || res.status === 410) {
      return { ok: false, status: res.status, permanent: true };
    }
    return { ok: false, status: res.status };
  } catch {
    return { ok: false, status: 0 };
  } finally {
    clearTimeout(timeout);
  }
}

/** Sends a push to every active subscription of a user, honoring preferences. */
export async function sendPushToUser(
  userId: string,
  input: PushPayloadInput,
  options: { fetchImpl?: typeof fetch; now?: Date } = {}
): Promise<PushDeliverySummary> {
  const vapid = getVapidConfig();
  if (!vapid) return { configured: false, attempted: 0, delivered: 0, failed: 0, skipped: "not_configured" };
  const now = options.now ?? new Date();
  const [user, subs] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { notifJson: true, deletedAt: true } }),
    prisma.pushSubscription.findMany({
      where: {
        userId,
        disabledAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
      orderBy: { updatedAt: "desc" },
      take: 25,
    }),
  ]);
  if (!user || user.deletedAt) return { configured: true, attempted: 0, delivered: 0, failed: 0, skipped: "user" };
  if (subs.length === 0) return { configured: true, attempted: 0, delivered: 0, failed: 0, skipped: "no_subscriptions" };
  const prefs = parseJsonObject(user.notifJson);
  const built = buildPushPayload(prefs, input, now);
  if (!built) return { configured: true, attempted: 0, delivered: 0, failed: 0, skipped: "preferences" };

  const fetchImpl = options.fetchImpl ?? fetch;
  let delivered = 0;
  let failed = 0;
  await Promise.all(
    subs.map(async (sub) => {
      const result = await deliverToSubscription(sub, built.payload, vapid, built.urgency, fetchImpl);
      if (result.ok) {
        delivered += 1;
        await prisma.pushSubscription
          .update({
            where: { id: sub.id },
            data: { lastDeliveryAt: now, lastFailureAt: null, failureCount: 0 },
          })
          .catch(() => undefined);
        return;
      }
      failed += 1;
      if (result.permanent) {
        await prisma.pushSubscription
          .update({
            where: { id: sub.id },
            data: {
              disabledAt: now,
              lastFailureAt: now,
              failureCount: { increment: 1 },
            },
          })
          .catch(() => undefined);
      } else {
        await prisma.pushSubscription
          .update({
            where: { id: sub.id },
            data: {
              lastFailureAt: now,
              failureCount: { increment: 1 },
            },
          })
          .catch(() => undefined);
      }
    })
  );
  return { configured: true, attempted: subs.length, delivered, failed };
}

/** Sends a direct test notification to a single user's active devices. */
export async function sendTestPush(
  userId: string,
  options: { fetchImpl?: typeof fetch } = {}
): Promise<PushDeliverySummary> {
  return sendPushToUser(
    userId,
    {
      title: "Nova notifications are working",
      body: "This is a test notification from your Nova settings.",
      category: "system",
      tag: "nova-test",
      url: "/app?open=settings",
      allowPreview: true,
      silent: false,
    },
    { fetchImpl: options.fetchImpl }
  );
}

/** Removes expired/disabled subscriptions; called opportunistically by APIs/jobs. */
export async function cleanupPushSubscriptions(now: Date = new Date()): Promise<number> {
  const expired = await prisma.pushSubscription.deleteMany({
    where: {
      OR: [
        { expiresAt: { lt: now } },
        { disabledAt: { not: null }, lastFailureAt: { lt: new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000) } },
      ],
    },
  });
  return expired.count;
}
