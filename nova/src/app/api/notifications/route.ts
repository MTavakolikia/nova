import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/server/security/api";
import { prisma } from "@/server/db";
import { parseJsonObject } from "@/server/json";

interface NotificationRow {
  id: string;
  type: string;
  title: string;
  body: string;
  dataJson: unknown;
  readAt: Date | null;
  createdAt: Date;
}

/**
 * GET /api/notifications — in-app notification feed.
 * Pending reminders (JSONB key `reminderAt`) are hidden until the jobs tick
 * publishes them; the JSONB `?` operator is backed by a GIN index.
 */
export const GET = withApi(
  async ({ auth, req }) => {
    const url = new URL(req.url);
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") ?? 50)));
    const userId = auth!.userId;
    const [notifications, unreadRows] = await Promise.all([
      prisma.$queryRaw<NotificationRow[]>`
        SELECT "id", "type", "title", "body", "dataJson", "readAt", "createdAt"
        FROM "Notification"
        WHERE "userId" = ${userId} AND NOT ("dataJson" ? 'reminderAt')
        ORDER BY "createdAt" DESC
        LIMIT ${limit}
      `,
      prisma.$queryRaw<Array<{ count: bigint | number }>>`
        SELECT COUNT(*)::int AS "count"
        FROM "Notification"
        WHERE "userId" = ${userId} AND "readAt" IS NULL AND NOT ("dataJson" ? 'reminderAt')
      `,
    ]);
    const unread = Number(unreadRows[0]?.count ?? 0);
    return NextResponse.json({
      notifications: notifications.map((n) => ({
        id: n.id, type: n.type, title: n.title, body: n.body,
        data: parseJsonObject(n.dataJson), readAt: n.readAt, createdAt: n.createdAt,
      })),
      unread,
    });
  },
  { auth: true }
);

const patchSchema = z.object({
  ids: z.array(z.string().cuid()).max(100).optional(),
  all: z.boolean().optional(),
});

/** POST — mark notifications read. */
export const POST = withApi(
  async ({ auth, body }) => {
    await prisma.notification.updateMany({
      where: {
        userId: auth!.userId,
        readAt: null,
        ...(body!.all ? {} : { id: { in: body!.ids ?? [] } }),
      },
      data: { readAt: new Date() },
    });
    return NextResponse.json({ ok: true });
  },
  { auth: true, body: patchSchema }
);
