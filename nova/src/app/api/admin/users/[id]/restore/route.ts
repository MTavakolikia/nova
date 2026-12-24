import { NextResponse } from "next/server";
import { withApi, ApiError } from "@/server/security/api";
import { prisma } from "@/server/db";
import { audit } from "@/server/audit";
import { ADMIN_USER_SELECT } from "@/server/admin/utils";

/** POST /api/admin/users/:id/restore — undo a soft delete. */
export const POST = withApi(
  async ({ params, auth, ip, req }) => {
    const id = params.id!;
    const target = await prisma.user.findUnique({
      where: { id },
      select: { id: true, deletedAt: true },
    });
    if (!target) throw new ApiError(404, "not_found", "User not found");
    if (!target.deletedAt) {
      const user = await prisma.user.findUniqueOrThrow({ where: { id }, select: ADMIN_USER_SELECT });
      return NextResponse.json({ user });
    }
    const user = await prisma.user.update({
      where: { id },
      data: { deletedAt: null },
      select: ADMIN_USER_SELECT,
    });
    await audit(auth!.userId, "ADMIN_USER_RESTORED", {
      targetType: "user",
      targetId: id,
      ip,
      userAgent: req.headers.get("user-agent") ?? undefined,
    });
    return NextResponse.json({ user });
  },
  { admin: true, userRateLimit: "defaultApi" }
);
