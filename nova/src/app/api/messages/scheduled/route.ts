import { NextResponse } from "next/server";
import { withApi } from "@/server/security/api";
import { listScheduledMessages } from "@/server/services/messages";

/** GET /api/messages/scheduled — the caller's pending scheduled messages. */
export const GET = withApi(
  async ({ auth }) => {
    const messages = await listScheduledMessages(auth!.userId);
    return NextResponse.json({ messages });
  },
  { auth: true, userRateLimit: "defaultApi" }
);
