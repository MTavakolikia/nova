import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/server/security/api";
import { deleteMessage, forwardMessages } from "@/server/services/messages";
import { audit } from "@/server/audit";

const bulkSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("delete"),
    messageIds: z.array(z.string().cuid()).min(1).max(50),
  }),
  z.object({
    action: z.literal("forward"),
    messageIds: z.array(z.string().cuid()).min(1).max(50),
    targetConversationIds: z.array(z.string().cuid()).min(1).max(10),
  }),
]);

/**
 * POST /api/messages/bulk — bounded multi-select operations.
 *
 * Every message is still authorized individually by the messaging service
 * (sender/moderator for delete, source membership for forward). Partial
 * failures are reported explicitly rather than silently ignored.
 */
export const POST = withApi(
  async ({ auth, body, ip }) => {
    const input = body!;
    const ids = [...new Set(input.messageIds)];
    if (input.action === "delete") {
      let deleted = 0;
      const failed: string[] = [];
      for (const id of ids) {
        try {
          await deleteMessage(id, auth!.userId, true);
          deleted += 1;
        } catch {
          failed.push(id);
        }
      }
      await audit(auth!.userId, "MESSAGE_BULK_DELETED", {
        ip,
        meta: { requested: ids.length, deleted, failed: failed.length },
      });
      return NextResponse.json({ deleted, failed });
    }
    const forwarded = await forwardMessages(ids, input.targetConversationIds, auth!.userId);
    await audit(auth!.userId, "MESSAGE_BULK_FORWARDED", {
      ip,
      meta: { requested: ids.length, forwarded },
    });
    return NextResponse.json({ forwarded });
  },
  { auth: true, body: bulkSchema, rateLimit: "reaction", userRateLimit: "reaction" }
);
