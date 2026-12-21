import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/server/security/api";
import { prisma } from "@/server/db";
import { audit } from "@/server/audit";

/** GET /api/contacts — contact list + blocked list. */
export const GET = withApi(
  async ({ auth }) => {
    const contacts = await prisma.contact.findMany({
      where: { ownerId: auth!.userId },
      include: {
        contact: {
          select: { id: true, username: true, displayName: true, avatarFileId: true, statusText: true, privacyJson: true },
        },
      },
      orderBy: { createdAt: "asc" },
    });
    const blocked = await prisma.blockedUser.findMany({
      where: { blockerId: auth!.userId },
      select: { blocked: { select: { id: true, username: true, displayName: true } } },
    });
    // Privacy filter: respect contact's privacy settings for phone-visibility style fields.
    return NextResponse.json({
      contacts: contacts.map((c) => ({
        id: c.id,
        alias: c.alias,
        user: { id: c.contact.id, username: c.contact.username, displayName: c.contact.displayName, avatarFileId: c.contact.avatarFileId, statusText: c.contact.statusText },
      })),
      blocked: blocked.map((b) => b.blocked),
    });
  },
  { auth: true }
);

const actionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("add"), userId: z.string().cuid() }),
  z.object({ action: z.literal("remove"), userId: z.string().cuid() }),
  z.object({ action: z.literal("block"), userId: z.string().cuid(), reason: z.string().max(300).optional() }),
  z.object({ action: z.literal("unblock"), userId: z.string().cuid() }),
  z.object({
    action: z.literal("report"),
    targetType: z.enum(["USER", "MESSAGE", "CONVERSATION"]),
    targetId: z.string().cuid(),
    reason: z.string().min(1).max(500),
  }),
]);

/** POST /api/contacts — add/remove/block/unblock/report. */
export const POST = withApi(
  async ({ auth, body, ip }) => {
    const input = body!;
    switch (input.action) {
      case "add": {
        const target = await prisma.user.findFirst({ where: { id: input.userId, deletedAt: null }, select: { id: true } });
        if (!target) return NextResponse.json({ error: { code: "not_found", message: "User not found" } }, { status: 404 });
        await prisma.contact.upsert({
          where: { ownerId_contactId: { ownerId: auth!.userId, contactId: input.userId } },
          update: {},
          create: { ownerId: auth!.userId, contactId: input.userId },
        });
        return NextResponse.json({ ok: true });
      }
      case "remove": {
        await prisma.contact.deleteMany({ where: { ownerId: auth!.userId, contactId: input.userId } });
        return NextResponse.json({ ok: true });
      }
      case "block": {
        if (input.userId === auth!.userId) {
          return NextResponse.json({ error: { code: "bad_request", message: "Cannot block yourself" } }, { status: 400 });
        }
        await prisma.blockedUser.upsert({
          where: { blockerId_blockedId: { blockerId: auth!.userId, blockedId: input.userId } },
          update: {},
          create: { blockerId: auth!.userId, blockedId: input.userId, reason: input.reason },
        });
        await audit(auth!.userId, "USER_BLOCKED", { ip, targetId: input.userId, targetType: "user" });
        return NextResponse.json({ ok: true });
      }
      case "unblock": {
        await prisma.blockedUser.deleteMany({ where: { blockerId: auth!.userId, blockedId: input.userId } });
        return NextResponse.json({ ok: true });
      }
      case "report": {
        await prisma.report.create({
          data: {
            reporterId: auth!.userId,
            targetType: input.targetType,
            targetId: input.targetId,
            reason: input.reason,
          },
        });
        await audit(auth!.userId, "CONTENT_REPORTED", { ip, targetId: input.targetId, targetType: input.targetType });
        return NextResponse.json({ ok: true });
      }
    }
  },
  { auth: true, body: actionSchema }
);
