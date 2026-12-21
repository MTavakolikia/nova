import { NextResponse } from "next/server";
import { withApi } from "@/server/security/api";
import { listMessages, sendMessage, listMessagesQuery, sendMessageSchema } from "@/server/services/messages";
import { getHub } from "@/server/realtime";


/** GET /api/conversations/:id/messages — cursor-paginated history. */
export const GET = withApi(
  async ({ auth, req, params }) => {
    const id = params.id!;
    const url = new URL(req.url);
    const query = listMessagesQuery.parse({
      before: url.searchParams.get("before") ?? undefined,
      after: url.searchParams.get("after") ?? undefined,
      limit: url.searchParams.get("limit") ?? undefined,
    });
    const result = await listMessages(id, auth!.userId, query);
    return NextResponse.json(result);
  },
  { auth: true }
);

/** POST /api/conversations/:id/messages — send a message. */
export const POST = withApi(
  async ({ auth, body, params }) => {
    const id = params.id!;
    const message = await sendMessage(id, auth!.userId, body!);
    void getHub;
    return NextResponse.json({ message });
  },
  { auth: true, body: sendMessageSchema, rateLimit: "messageSend", userRateLimit: "messageSend" }
);
