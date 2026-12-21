import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/server/security/api";
import { prisma } from "@/server/db";
import { requireMembership, isAdmin } from "@/server/policies/conversations";
import { getHub } from "@/server/realtime";


/** GET — list active invite links (admins). */
export const GET = withApi(
  async ({ auth, params }) => {
    const id = params.id!;
    const m = await requireMembership(id, auth!.userId);
    if (!isAdmin(m)) {
      return NextResponse.json({ error: { code: "forbidden", message: "Administrator permission required" } }, { status: 403 });
    }
    const invites = await prisma.groupInvitation.findMany({
      where: { conversationId: id, revokedAt: null },
      select: { id: true, token: true, expiresAt: true, maxUses: true, uses: true, createdAt: true },
    });
    return NextResponse.json({ invites });
  },
  { auth: true }
);

const createSchema = z.object({
  expiresInHours: z.number().int().min(1).max(24 * 30).nullable().optional(),
  maxUses: z.number().int().min(1).max(10000).nullable().optional(),
});

/** POST — create an invite link with configurable expiry and usage limits. */
export const POST = withApi(
  async ({ auth, body, params }) => {
    const id = params.id!;
    const m = await requireMembership(id, auth!.userId);
    if (!isAdmin(m)) {
      return NextResponse.json({ error: { code: "forbidden", message: "Administrator permission required" } }, { status: 403 });
    }
    const input = body!;
    const invite = await prisma.groupInvitation.create({
      data: {
        conversationId: id,
        createdById: auth!.userId,
        expiresAt: input.expiresInHours ? new Date(Date.now() + input.expiresInHours * 3600 * 1000) : null,
        maxUses: input.maxUses ?? null,
      },
      select: { id: true, token: true, expiresAt: true, maxUses: true },
    });
    const hub = getHub();
    void hub;
    return NextResponse.json({
      invite: { ...invite, url: `${process.env.APP_URL}/join/${invite.token}` },
    });
  },
  { auth: true, body: createSchema }
);

/** DELETE — revoke an invite (admins). */
export const DELETE = withApi(
  async ({ auth, params, req }) => {
    const id = params.id!;
    const m = await requireMembership(id, auth!.userId);
    if (!isAdmin(m)) {
      return NextResponse.json({ error: { code: "forbidden", message: "Administrator permission required" } }, { status: 403 });
    }
    const token = new URL(req.url).searchParams.get("token") ?? "";
    await prisma.groupInvitation.updateMany({
      where: { conversationId: id, token, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return NextResponse.json({ ok: true });
  },
  { auth: true }
);
