import { NextResponse } from "next/server";
import { prisma } from "@/server/db";
import { getHub } from "@/server/realtime";

/** GET /api/health — liveness/readiness probe (no auth; no sensitive data). */
export async function GET() {
  const checks: Record<string, string> = {};
  let healthy = true;
  try {
    await prisma.$queryRaw`SELECT 1`;
    checks.database = "ok";
  } catch {
    checks.database = "unreachable";
    healthy = false;
  }
  const hub = getHub();
  checks.realtime = hub ? "ok" : "starting";

  return NextResponse.json(
    {
      status: healthy ? "ok" : "degraded",
      checks,
      realtime: hub?.stats() ?? null,
      version: "1.0.0",
      time: new Date().toISOString(),
    },
    { status: healthy ? 200 : 503 }
  );
}
