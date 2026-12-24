import { NextResponse } from "next/server";

/** GET /api/health/live — process liveness (never touches dependencies). */
export async function GET() {
  return NextResponse.json(
    { status: "live", time: new Date().toISOString() },
    { headers: { "cache-control": "no-store" } }
  );
}
