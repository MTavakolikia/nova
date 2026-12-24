import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi, ApiError } from "@/server/security/api";
import { prisma } from "@/server/db";
import { audit } from "@/server/audit";

const patchSchema = z.object({
  status: z.enum(["OPEN", "RESOLVED", "DISMISSED"]),
  resolutionNote: z.string().trim().max(500).optional(),
});

/** PATCH /api/admin/reports/:id — resolve, dismiss or reopen a report. */
export const PATCH = withApi(
  async ({ params, body, auth, ip, req }) => {
    const id = params.id!;
    const input = body!;
    const existing = await prisma.report.findUnique({
      where: { id },
      select: { id: true, targetType: true, targetId: true, status: true },
    });
    if (!existing) throw new ApiError(404, "not_found", "Report not found");

    const reopening = input.status === "OPEN";
    const report = await prisma.report.update({
      where: { id },
      data: {
        status: input.status,
        resolvedAt: reopening ? null : new Date(),
        resolvedById: reopening ? null : auth!.userId,
        resolutionNote: reopening ? "" : input.resolutionNote ?? "",
      },
      select: {
        id: true, reporterId: true, targetType: true, targetId: true, reason: true,
        status: true, resolvedAt: true, resolvedById: true, resolutionNote: true, createdAt: true,
      },
    });
    await audit(auth!.userId, "ADMIN_REPORT_UPDATED", {
      targetType: "report",
      targetId: id,
      ip,
      userAgent: req.headers.get("user-agent") ?? undefined,
      meta: {
        status: input.status,
        targetType: existing.targetType,
        targetId: existing.targetId,
        previousStatus: existing.status,
      },
    });
    return NextResponse.json({ report });
  },
  { admin: true, userRateLimit: "defaultApi", body: patchSchema }
);
