import { NextResponse } from "next/server";
import { withApi } from "@/server/security/api";
import { getVapidConfig } from "@/server/services/push";

/** GET /api/push/public-key — VAPID public key + configuration status (no secrets). */
export const GET = withApi(
  async () => {
    let config = null;
    try {
      config = getVapidConfig();
    } catch {
      config = null;
    }
    return NextResponse.json({
      configured: Boolean(config),
      publicKey: config?.publicKey ?? null,
    });
  },
  { auth: true, userRateLimit: "defaultApi" }
);
