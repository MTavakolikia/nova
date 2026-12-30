import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/server/security/api";
import { audit } from "@/server/audit";
import {
  editMessage, deleteMessage, toggleReaction, pinMessage, forwardMessages, editMessageSchema,
  votePoll, closePoll, toggleChecklistItem, voteSchema, checklistToggleSchema,
} from "@/server/services/messages";


const patchSchema = z.object({ content: z.string().max(20000) });

/** PATCH /api/messages/:id — edit own message. */
export const PATCH = withApi(
  async ({ auth, body, params }) => {
    const id = params.id!;
    const message = await editMessage(id, auth!.userId, body!.content);
    return NextResponse.json({ message });
  },
  { auth: true, body: patchSchema, rateLimit: "defaultApi" }
);

const deleteSchema = z.object({ forAll: z.boolean().default(true) });

/** DELETE /api/messages/:id — delete (sender or moderator). */
export const DELETE = withApi(
  async ({ auth, body, params, ip }) => {
    const id = params.id!;
    await deleteMessage(id, auth!.userId, body?.forAll ?? true);
    await audit(auth!.userId, "MESSAGE_DELETED", { ip, targetId: id, targetType: "message" });
    return NextResponse.json({ ok: true });
  },
  { auth: true, body: deleteSchema }
);

const actionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("react"), emoji: z.string().min(1).max(16) }),
  z.object({ action: z.literal("pin"), pinned: z.boolean() }),
  z.object({ action: z.literal("forward"), targetConversationIds: z.array(z.string().cuid()).min(1).max(10) }),
  z.object({ action: z.literal("vote") }).merge(voteSchema),
  z.object({ action: z.literal("closePoll") }),
  z.object({ action: z.literal("toggleChecklistItem") }).merge(checklistToggleSchema),
]);

/** POST /api/messages/:id — react / pin / forward (one authorization point). */
export const POST = withApi(
  async ({ auth, body, params }) => {
    const id = params.id!;
    const input = body!;
    if (input.action === "react") {
      await toggleReaction(id, auth!.userId, input.emoji);
      return NextResponse.json({ ok: true });
    }
    if (input.action === "pin") {
      await pinMessage(id, auth!.userId, input.pinned);
      return NextResponse.json({ ok: true });
    }
    if (input.action === "vote") {
      const poll = await votePoll(id, input.optionId, auth!.userId);
      return NextResponse.json({ poll });
    }
    if (input.action === "closePoll") {
      const poll = await closePoll(id, auth!.userId);
      return NextResponse.json({ poll });
    }
    if (input.action === "toggleChecklistItem") {
      const checklist = await toggleChecklistItem(id, input.itemId, auth!.userId, input.done);
      return NextResponse.json({ checklist });
    }
    const count = await forwardMessages([id], input.targetConversationIds, auth!.userId);
    return NextResponse.json({ forwarded: count });
  },
  { auth: true, body: actionSchema, rateLimit: "reaction" }
);

void editMessageSchema;
