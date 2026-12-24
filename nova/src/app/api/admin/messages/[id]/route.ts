import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi, ApiError } from "@/server/security/api";
import { prisma } from "@/server/db";
import { audit } from "@/server/audit";
import { getHub } from "@/server/realtime";

const patchSchema = z.object({ deleted: z.boolean() });

/** PATCH /api/admin/messages/:id — moderate (soft delete or restore) a message. */
export const PATCH = withApi(
  async ({ params, body, auth, ip, req }) => {
    const id = params.id!;
    const input = body!;
    const existing = await prisma.message.findUnique({
      where: { id },
      select: { id: true, conversationId: true, deletedAt: true },
    });
    if (!existing) throw new ApiError(404, "not_found", "Message not found");

    const message = await prisma.message.update({
      where: { id },
      data: input.deleted
        ? { deletedAt: new Date(), deletedForAll: true }
        : { deletedAt: null, deletedForAll: false },
      select: { id: true, conversationId: true, deletedAt: true, deletedForAll: true },
    });
    await audit(auth!.userId, input.deleted ? "ADMIN_MESSAGE_DELETED" : "ADMIN_MESSAGE_RESTORED", {
      targetType: "message",
      targetId: id,
      ip,
      userAgent: req.headers.get("user-agent") ?? undefined,
      meta: { conversationId: message.conversationId },
    });
    const hub = getHub();
    if (hub) {
      void hub
        .publishToMembers(message.conversationId, {
          type: input.deleted ? "message:deleted" : "message:updated",
          conversationId: message.conversationId,
          messageId: id,
          actorId: auth!.userId,
        })
        .catch(() => {});
    }
    return NextResponse.json({ ok: true, message });
  },
  { admin: true, userRateLimit: "defaultApi", body: patchSchema }
);
