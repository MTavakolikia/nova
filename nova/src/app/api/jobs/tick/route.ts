import { NextRequest, NextResponse } from "next/server";
import { publishScheduledMessages } from "@/server/services/messages";
import { prisma } from "@/server/db";
import { getHub } from "@/server/realtime";

/**
 * POST /api/jobs/tick — background job runner.
 *
 * In-process timers cannot live inside Next route handlers across serverless
 * invocations, so the custom server (server.js) calls this endpoint on an
 * interval with a bearer secret; external schedulers (cron, Kubernetes CronJob,
 * GitHub Actions) can hit the same endpoint. Protected by CRON_SECRET.
 */
export async function POST(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  const auth = req.headers.get("authorization");
  if (!secret || auth !== `Bearer ${secret}`) {
    return NextResponse.json({ error: { code: "unauthorized" } }, { status: 401 });
  }

  const results: Record<string, number | string> = {};

  // 1. Publish due scheduled messages
  try {
    results.publishedMessages = await publishScheduledMessages();
  } catch (err) {
    results.publishedMessages = String(err instanceof Error ? err.message : err);
  }

  // 2. Deliver due reminders (notifications created with future createdAt by
  //    the AI reminder tool are published to the feed when due)
  try {
    const due = await prisma.notification.findMany({
      where: { dataJson: { contains: '"reminderAt"' }, readAt: null },
      take: 50,
    });
    let delivered = 0;
    const hub = getHub();
    for (const n of due) {
      const data = safeParse(n.dataJson) as { reminderAt?: string; published?: boolean };
      if (data?.reminderAt && !data.published && new Date(data.reminderAt) <= new Date()) {
        await prisma.notification.update({
          where: { id: n.id },
          data: { createdAt: new Date(), dataJson: JSON.stringify({ ...data, published: true }) },
        });
        hub?.publishToUser(n.userId, { type: "notification", notification: { id: n.id, title: n.title, body: n.body, type: "REMINDER" } });
        delivered++;
      }
    }
    results.reminders = delivered;
  } catch (err) {
    results.reminders = String(err instanceof Error ? err.message : err);
  }

  // 3. Housekeeping: expire stale verification tokens
  try {
    const removed = await prisma.verificationToken.deleteMany({
      where: { expiresAt: { lt: new Date() } },
    });
    results.expiredTokens = removed.count;
  } catch (err) {
    results.expiredTokens = String(err instanceof Error ? err.message : err);
  }

  return NextResponse.json({ ok: true, results });
}

function safeParse(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}
