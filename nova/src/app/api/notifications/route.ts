import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/server/security/api";
import { prisma } from "@/server/db";

/** GET /api/notifications — in-app notification feed. */
export const GET = withApi(
  async ({ auth, req }) => {
    const url = new URL(req.url);
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") ?? 50)));
    const notifications = await prisma.notification.findMany({
      where: { userId: auth!.userId, dataJson: { not: { contains: '"reminderAt"' } } },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
    const unread = await prisma.notification.count({
      where: {
        userId: auth!.userId,
        readAt: null,
        dataJson: { not: { contains: '"reminderAt"' } },
      },
    });
    return NextResponse.json({
      notifications: notifications.map((n) => ({
        id: n.id, type: n.type, title: n.title, body: n.body,
        data: safeJson(n.dataJson), readAt: n.readAt, createdAt: n.createdAt,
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

function safeJson(json: string): unknown {
  try {
    return JSON.parse(json || "{}");
  } catch {
    return {};
  }
}
