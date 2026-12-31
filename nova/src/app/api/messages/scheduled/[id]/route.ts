import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/server/security/api";
import {
  cancelScheduledMessage,
  publishScheduledMessageNow,
  updateScheduledMessage,
  updateScheduledSchema,
} from "@/server/services/messages";

/** PATCH /api/messages/scheduled/:id — edit/reschedule an own pending message. */
export const PATCH = withApi(
  async ({ auth, body, params }) => {
    const message = await updateScheduledMessage(params.id!, auth!.userId, body!);
    return NextResponse.json({ message });
  },
  { auth: true, body: updateScheduledSchema, userRateLimit: "scheduledMessage" }
);

const postSchema = z.object({ action: z.literal("send_now") });

/** POST /api/messages/scheduled/:id — publish an own scheduled message immediately. */
export const POST = withApi(
  async ({ auth, params }) => {
    const message = await publishScheduledMessageNow(params.id!, auth!.userId);
    return NextResponse.json({ message });
  },
  { auth: true, body: postSchema, rateLimit: "messageSend", userRateLimit: "messageSend" }
);

/** DELETE /api/messages/scheduled/:id — cancel/delete an own pending message. */
export const DELETE = withApi(
  async ({ auth, params }) => {
    await cancelScheduledMessage(params.id!, auth!.userId);
    return NextResponse.json({ ok: true });
  },
  { auth: true, userRateLimit: "scheduledMessage" }
);
