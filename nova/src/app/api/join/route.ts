import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/server/security/api";
import { joinByInviteToken } from "@/server/services/conversations";

const schema = z.object({ token: z.string().min(8).max(100) });

/** POST /api/join — join a conversation via invite token. */
export const POST = withApi(
  async ({ auth, body }) => {
    const conversationId = await joinByInviteToken(body!.token, auth!.userId);
    return NextResponse.json({ conversationId });
  },
  { auth: true, body: schema }
);
