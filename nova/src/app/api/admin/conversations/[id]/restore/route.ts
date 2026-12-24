import { NextResponse } from "next/server";
import { withApi, ApiError } from "@/server/security/api";
import { prisma } from "@/server/db";
import { audit } from "@/server/audit";
import { getHub } from "@/server/realtime";
import { ADMIN_CONVERSATION_SELECT, attachConversationCreator } from "@/server/admin/utils";

/** POST /api/admin/conversations/:id/restore — restore a soft-deleted chat. */
export const POST = withApi(
  async ({ params, auth, ip, req }) => {
    const id = params.id!;
    const existing = await prisma.conversation.findUnique({
      where: { id },
      select: { id: true, deletedAt: true },
    });
    if (!existing) throw new ApiError(404, "not_found", "Conversation not found");
    if (!existing.deletedAt) {
      const conversation = await prisma.conversation.findUniqueOrThrow({
        where: { id },
        select: ADMIN_CONVERSATION_SELECT,
      });
      return NextResponse.json({ conversation: await attachConversationCreator(conversation) });
    }

    const conversation = await prisma.conversation.update({
      where: { id },
      data: { deletedAt: null },
      select: ADMIN_CONVERSATION_SELECT,
    });
    await audit(auth!.userId, "ADMIN_CONVERSATION_RESTORED", {
      targetType: "conversation",
      targetId: id,
      ip,
      userAgent: req.headers.get("user-agent") ?? undefined,
    });
    const hub = getHub();
    if (hub) {
      void hub
        .publishToMembers(id, {
          type: "conversation:updated",
          conversationId: id,
          actorId: auth!.userId,
        })
        .catch(() => {});
    }
    return NextResponse.json({ conversation: await attachConversationCreator(conversation) });
  },
  { admin: true, userRateLimit: "defaultApi" }
);
