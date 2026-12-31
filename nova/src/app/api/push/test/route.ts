import { NextResponse } from "next/server";
import { withApi } from "@/server/security/api";
import { audit } from "@/server/audit";
import { sendTestPush } from "@/server/services/push";

/** POST /api/push/test — send a test push to the caller's registered devices. */
export const POST = withApi(
  async ({ auth, ip }) => {
    const result = await sendTestPush(auth!.userId);
    await audit(auth!.userId, "PUSH_TEST_SENT", {
      ip,
      meta: { configured: result.configured, attempted: result.attempted, delivered: result.delivered },
    });
    return NextResponse.json({
      configured: result.configured,
      attempted: result.attempted,
      delivered: result.delivered,
      failed: result.failed,
      skipped: result.skipped ?? null,
    });
  },
  { auth: true, rateLimit: "pushTest", userRateLimit: "pushTest" }
);
