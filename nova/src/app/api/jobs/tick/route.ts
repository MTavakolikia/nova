import { NextRequest, NextResponse } from "next/server";
import { createHash, timingSafeEqual } from "node:crypto";
import { publishScheduledMessages } from "@/server/services/messages";
import { prisma } from "@/server/db";
import { getHub } from "@/server/realtime";
import { jsonInput, parseJsonObject } from "@/server/json";

interface PendingReminder {
  id: string;
  userId: string;
  title: string;
  body: string;
  dataJson: unknown;
}

/**
 * POST /api/jobs/tick — background job runner.
 *
 * Protected by CRON_SECRET (constant-time bearer comparison). Called by the
 * custom server's in-process scheduler (server.js) or any external scheduler
 * (systemd timer, cron, Kubernetes CronJob). Handler failures are logged
 * server-side and reported with a generic status — internal error messages
 * are never returned to callers.
 */
export async function POST(req: NextRequest) {
  const secret = process.env.CRON_SECRET ?? "";
  const auth = req.headers.get("authorization") ?? "";
  const configured = secret.length >= 16 && !/change[_-]?me/i.test(secret);
  const digest = (value: string) => createHash("sha256").update(value).digest();
  const authorized =
    configured &&
    timingSafeEqual(digest(auth), digest(`Bearer ${secret}`));
  if (!authorized) {
    return NextResponse.json({ error: { code: "unauthorized" } }, { status: 401 });
  }

  const results: Record<string, number | string> = {};
  const failed = (job: string, err: unknown) => {
    console.error(
      JSON.stringify({
        ts: new Date().toISOString(),
        level: "error",
        msg: "job_failed",
        job,
        err: err instanceof Error ? err.message : String(err),
      })
    );
    results[job] = "failed";
  };

  // 1. Publish due scheduled messages
  try {
    results.publishedMessages = await publishScheduledMessages();
  } catch (err) {
    failed("publishedMessages", err);
  }

  // 2. Deliver due reminders. The notification data carries reminderAt while
  //    pending; once published we remove reminderAt and set published=true so
  //    the notification feed (which excludes pending reminder rows) includes it.
  try {
    // JSONB containment/existence filter (`?` operator) uses the GIN index on
    // Notification.dataJson instead of text-scanning a stringified blob.
    const due = await prisma.$queryRaw<PendingReminder[]>`
      SELECT "id", "userId", "title", "body", "dataJson"
      FROM "Notification"
      WHERE "dataJson" ? 'reminderAt' AND "readAt" IS NULL
      ORDER BY "createdAt" ASC
      LIMIT 100
    `;
    let delivered = 0;
    const hub = getHub();
    const now = new Date();
    for (const n of due) {
      const data = parseJsonObject(n.dataJson) as { reminderAt?: string; published?: boolean };
      if (!data.reminderAt) continue;
      if (data.published) continue;
      const dueAt = new Date(data.reminderAt);
      if (Number.isNaN(dueAt.getTime()) || dueAt > now) continue;
      const { reminderAt: _reminderAt, ...rest } = data;
      const updated = await prisma.notification.updateMany({
        where: { id: n.id, readAt: null },
        data: {
          createdAt: now,
          dataJson: jsonInput({ ...rest, published: true }),
        },
      });
      if (updated.count > 0) {
        hub?.publishToUser(n.userId, {
          type: "notification",
          notification: { id: n.id, title: n.title, body: n.body, type: "REMINDER" },
        });
        delivered++;
      }
    }
    results.reminders = delivered;
  } catch (err) {
    failed("reminders", err);
  }

  // 3. Housekeeping: expire stale verification tokens
  try {
    const removed = await prisma.verificationToken.deleteMany({
      where: { expiresAt: { lt: new Date() } },
    });
    results.expiredTokens = removed.count;
  } catch (err) {
    failed("expiredTokens", err);
  }

  // 4. Retention: purge AI messages older than each user's retention window.
  try {
    const settings = await prisma.userAISettings.findMany({
      select: { userId: true, retentionDays: true },
    });
    let purged = 0;
    for (const s of settings) {
      const cutoff = new Date(Date.now() - Math.max(1, s.retentionDays) * 24 * 3600 * 1000);
      const convs = await prisma.aIConversation.findMany({
        where: { userId: s.userId },
        select: { id: true },
      });
      if (convs.length === 0) continue;
      const res = await prisma.aIMessage.deleteMany({
        where: {
          conversationId: { in: convs.map((c) => c.id) },
          createdAt: { lt: cutoff },
        },
      });
      purged += res.count;
    }
    results.purgedAIMessages = purged;
  } catch (err) {
    failed("purgedAIMessages", err);
  }

  return NextResponse.json({ ok: true, results });
}
