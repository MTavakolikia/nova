import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/server/security/api";
import { prisma } from "@/server/db";
import { audit } from "@/server/audit";
import { requireMembership, canManageMembers } from "@/server/policies/conversations";
import { addMembers, removeMember, changeRole } from "@/server/services/conversations";
import { getHub } from "@/server/realtime";


/** POST /api/conversations/:id/members — add members (admins). */
export const POST = withApi(
  async ({ auth, body, params, ip }) => {
    const id = params.id!;
    const m = await requireMembership(id, auth!.userId);
    if (!canManageMembers(m)) {
      return NextResponse.json({ error: { code: "forbidden", message: "Administrator permission required" } }, { status: 403 });
    }
    const added = await addMembers(m, body!.userIds);
    if (added > 0) {
      await audit(auth!.userId, "MEMBERS_ADDED", {
        targetId: id,
        targetType: "conversation",
        ip,
        meta: { added },
      });
    }
    return NextResponse.json({ added });
  },
  { auth: true, body: z.object({ userIds: z.array(z.string().cuid()).min(1).max(100) }) }
);

const patchSchema = z.object({ userId: z.string().cuid(), role: z.enum(["ADMIN", "MEMBER", "SUBSCRIBER"]) });

/** PATCH — change a member's role (admins; owner-only for admin grants). */
export const PATCH = withApi(
  async ({ auth, body, params, ip }) => {
    const id = params.id!;
    const m = await requireMembership(id, auth!.userId);
    if (!canManageMembers(m)) {
      return NextResponse.json({ error: { code: "forbidden", message: "Administrator permission required" } }, { status: 403 });
    }
    await changeRole(m, body!.userId, body!.role);
    await audit(auth!.userId, "MEMBER_ROLE_CHANGED", {
      targetId: id,
      targetType: "conversation",
      ip,
      meta: { userId: body!.userId, role: body!.role },
    });
    const hub = getHub();
    hub?.publishToMembers(id, { type: "conversation:updated", conversationId: id, actorId: auth!.userId });
    return NextResponse.json({ ok: true });
  },
  { auth: true, body: patchSchema }
);

const deleteSchema = z.object({ userId: z.string().cuid() });

/** DELETE — remove a member (admins). */
export const DELETE = withApi(
  async ({ auth, body, params, ip }) => {
    const id = params.id!;
    const m = await requireMembership(id, auth!.userId);
    if (!canManageMembers(m)) {
      return NextResponse.json({ error: { code: "forbidden", message: "Administrator permission required" } }, { status: 403 });
    }
    await removeMember(m, body!.userId, auth!.userId);
    await audit(auth!.userId, "MEMBER_REMOVED", {
      targetId: id,
      targetType: "conversation",
      ip,
      meta: { userId: body!.userId },
    });
    const hub = getHub();
    hub?.publishToMembers(id, { type: "conversation:updated", conversationId: id, actorId: auth!.userId });
    return NextResponse.json({ ok: true });
  },
  { auth: true, body: deleteSchema }
);
