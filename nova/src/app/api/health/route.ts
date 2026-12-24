import { NextResponse } from "next/server";
import { prisma } from "@/server/db";
import { getHub } from "@/server/realtime";

/**
 * GET /api/health — liveness/readiness probe (no auth; no sensitive data).
 * Returns 503 when the database is unreachable. Realtime reports `starting`
 * until the WS hub is attached; that alone does not fail readiness.
 */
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
      version: process.env.npm_package_version ?? "1.0.0",
      uptimeSec: Math.floor(process.uptime()),
      time: new Date().toISOString(),
    },
    { status: healthy ? 200 : 503, headers: { "cache-control": "no-store" } }
  );
}
