import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi, ApiError } from "@/server/security/api";
import { prisma } from "@/server/db";
import { audit } from "@/server/audit";
import { createPrivateConversation } from "@/server/services/conversations";
import { sendMessage, sendMessageSchema } from "@/server/services/messages";

const adminMessageSchema = z.object({
  content: z.string().trim().min(1, "Message content is required").max(20000),
  silent: z.boolean().optional(),
});

/**
 * POST /api/admin/users/:id/messages — super-admin direct message to a user.
 *
 * Persists through the regular messaging service so the message appears in
 * the admin↔user private conversation history, fans out over realtime, and
 * triggers normal notification preferences. Sender identity is always the
 * authenticated admin (never impersonated). Rate-limited and audited.
 */
export const POST = withApi(
  async ({ auth, body, params, ip }) => {
    const target = await prisma.user.findFirst({
      where: { id: params.id!, deletedAt: null },
      select: { id: true, suspendedAt: true, displayName: true },
    });
    if (!target) throw new ApiError(404, "not_found", "User not found");
    if (target.id === auth!.userId) {
      throw new ApiError(400, "bad_request", "Cannot send an admin message to yourself");
    }
    const conversationId = await createPrivateConversation(auth!.userId, target.id);
    const input = sendMessageSchema.parse({
      type: "TEXT",
      content: body!.content,
      silent: body!.silent ?? false,
      attachmentIds: [],
    });
    const message = await sendMessage(conversationId, auth!.userId, input);
    await audit(auth!.userId, "ADMIN_MESSAGE_SENT", {
      ip,
      targetType: "user",
      targetId: target.id,
      meta: { conversationId, messageId: message.id, silent: input.silent ?? false },
    });
    return NextResponse.json({ message, conversationId }, { status: 201 });
  },
  {
    admin: true,
    body: adminMessageSchema,
    rateLimit: "messageSend",
    userRateLimit: "adminMessage",
  }
);
