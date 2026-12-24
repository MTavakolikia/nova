import { NextResponse } from "next/server";
import { prisma } from "@/server/db";

/** GET /api/health/ready — readiness: database must answer a trivial query. */
export async function GET() {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return NextResponse.json(
      { status: "ready", checks: { database: "ok" }, time: new Date().toISOString() },
      { headers: { "cache-control": "no-store" } }
    );
  } catch {
    return NextResponse.json(
      { status: "not_ready", checks: { database: "unreachable" }, time: new Date().toISOString() },
      { status: 503, headers: { "cache-control": "no-store" } }
    );
  }
}
