import { NextResponse } from "next/server";
import { withApi, ApiError } from "@/server/security/api";
import { prisma } from "@/server/db";
import { audit } from "@/server/audit";
import { revokeUserAccess } from "@/server/admin/utils";

/** POST /api/admin/users/:id/revoke-sessions — force logout all devices. */
export const POST = withApi(
  async ({ params, auth, ip, req }) => {
    const id = params.id!;
    const target = await prisma.user.findUnique({
      where: { id },
      select: { id: true, deletedAt: true },
    });
    if (!target) throw new ApiError(404, "not_found", "User not found");
    const keepOwn = target.id === auth!.userId ? auth!.sessionId : undefined;
    const revoked = await revokeUserAccess(target.id, keepOwn);
    await audit(auth!.userId, "ADMIN_USER_SESSIONS_REVOKED", {
      targetType: "user",
      targetId: target.id,
      ip,
      userAgent: req.headers.get("user-agent") ?? undefined,
      meta: { revoked },
    });
    return NextResponse.json({ ok: true, revoked });
  },
  { admin: true, userRateLimit: "defaultApi" }
);
