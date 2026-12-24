import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi, ApiError } from "@/server/security/api";
import { prisma } from "@/server/db";
import { audit } from "@/server/audit";
import { getHub } from "@/server/realtime";
import { ADMIN_CONVERSATION_SELECT, attachConversationCreator } from "@/server/admin/utils";

const patchSchema = z
  .object({
    title: z.string().trim().min(1).max(100).optional(),
    description: z.string().trim().max(500).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "At least one field is required" });

/** PATCH /api/admin/conversations/:id — edit title/description. */
export const PATCH = withApi(
  async ({ params, body, auth, ip, req }) => {
    const id = params.id!;
    const input = body!;
    const existing = await prisma.conversation.findUnique({
      where: { id },
      select: { id: true, title: true, description: true, deletedAt: true },
    });
    if (!existing) throw new ApiError(404, "not_found", "Conversation not found");
    if (existing.deletedAt) {
      throw new ApiError(400, "conversation_deleted", "Restore the conversation before editing");
    }

    const conversation = await prisma.conversation.update({
      where: { id },
      data: {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
      },
      select: ADMIN_CONVERSATION_SELECT,
    });
    await audit(auth!.userId, "ADMIN_CONVERSATION_UPDATED", {
      targetType: "conversation",
      targetId: id,
      ip,
      userAgent: req.headers.get("user-agent") ?? undefined,
      meta: { fields: Object.keys(input) },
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
  { admin: true, userRateLimit: "defaultApi", body: patchSchema }
);

/** DELETE /api/admin/conversations/:id — soft delete / hide a conversation. */
export const DELETE = withApi(
  async ({ params, auth, ip, req }) => {
    const id = params.id!;
    const existing = await prisma.conversation.findUnique({
      where: { id },
      select: { id: true, deletedAt: true },
    });
    if (!existing) throw new ApiError(404, "not_found", "Conversation not found");
    if (existing.deletedAt) return NextResponse.json({ ok: true });

    await prisma.conversation.update({ where: { id }, data: { deletedAt: new Date() } });
    await audit(auth!.userId, "ADMIN_CONVERSATION_DELETED", {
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
    return NextResponse.json({ ok: true });
  },
  { admin: true, userRateLimit: "defaultApi" }
);
