import { NextResponse } from "next/server";
import { withApi } from "@/server/security/api";
import { runAIAction, actionSchema } from "@/server/ai/actions";

/** POST /api/ai/actions — one-shot AI transforms (rewrite, translate, ...). */
export const POST = withApi(
  async ({ auth, body }) => {
    const result = await runAIAction(auth!.userId, body!);
    return NextResponse.json(result);
  },
  { auth: true, body: actionSchema, rateLimit: "aiAction", userRateLimit: "aiAction" }
);
