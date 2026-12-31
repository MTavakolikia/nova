import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/server/security/api";
import { prisma } from "@/server/db";
import { audit } from "@/server/audit";
import { parseJsonObject } from "@/server/json";

function parsePrivacy(json: unknown): Record<string, unknown> {
  return parseJsonObject(json);
}

/** GET /api/contacts — contact list + blocked list. */
export const GET = withApi(
  async ({ auth }) => {
    const viewerId = auth!.userId;
    const contacts = await prisma.contact.findMany({
      where: { ownerId: viewerId },
      include: {
        contact: {
          select: { id: true, username: true, displayName: true, avatarFileId: true, statusText: true, privacyJson: true },
        },
      },
      orderBy: { createdAt: "asc" },
    });
    // Profile photos restricted to "contacts" are visible only when the target
    // has the viewer in their own contact list.
    const contactOnlyIds = contacts
      .filter((c) => parsePrivacy(c.contact.privacyJson).profilePhoto === "contacts")
      .map((c) => c.contact.id);
    const reverseContacts = contactOnlyIds.length > 0
      ? await prisma.contact.findMany({
          where: { ownerId: { in: contactOnlyIds }, contactId: viewerId },
          select: { ownerId: true },
        })
      : [];
    const reverseSet = new Set(reverseContacts.map((r) => r.ownerId));

    const blocked = await prisma.blockedUser.findMany({
      where: { blockerId: viewerId },
      select: { blocked: { select: { id: true, username: true, displayName: true } } },
    });
    return NextResponse.json({
      contacts: contacts.map((c) => {
        const privacy = parsePrivacy(c.contact.privacyJson);
        const photoSetting = privacy.profilePhoto ?? "everyone";
        const photoVisible =
          photoSetting === "everyone" ||
          (photoSetting === "contacts" && reverseSet.has(c.contact.id));
        return {
          id: c.id,
          alias: c.alias,
          firstName: c.firstName,
          lastName: c.lastName,
          createdAt: c.createdAt,
          user: {
            id: c.contact.id,
            username: c.contact.username,
            displayName: c.contact.displayName,
            avatarFileId: photoVisible ? c.contact.avatarFileId : null,
            statusText: c.contact.statusText,
          },
        };
      }),
      blocked: blocked.map((b) => b.blocked),
    });
  },
  { auth: true }
);

const nameField = z.string().trim().max(60).optional();
const actionSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("add"),
      userId: z.string().cuid().optional(),
      username: z
        .string()
        .trim()
        .min(1)
        .max(64)
        .transform((value) => value.replace(/^@/, "").toLowerCase())
        .optional(),
      firstName: nameField,
      lastName: nameField,
    })
    .refine((value) => Boolean(value.userId || value.username), { message: "userId or username is required" }),
  z.object({
    action: z.literal("update"),
    userId: z.string().cuid(),
    firstName: nameField,
    lastName: nameField,
  }),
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

async function canAccessReportTarget(
  userId: string,
  targetType: "USER" | "MESSAGE" | "CONVERSATION",
  targetId: string
): Promise<boolean> {
  if (targetType === "USER") {
    const target = await prisma.user.findFirst({
      where: { id: targetId, deletedAt: null },
      select: { id: true },
    });
    return Boolean(target);
  }
  if (targetType === "MESSAGE") {
    const msg = await prisma.message.findFirst({
      where: { id: targetId, deletedAt: null },
      select: { conversationId: true },
    });
    if (!msg) return false;
    const member = await prisma.conversationMember.findFirst({
      where: { conversationId: msg.conversationId, userId, leftAt: null },
      select: { id: true },
    });
    return Boolean(member);
  }
  const conv = await prisma.conversation.findFirst({
    where: { id: targetId, deletedAt: null },
    select: { id: true },
  });
  if (!conv) return false;
  const member = await prisma.conversationMember.findFirst({
    where: { conversationId: conv.id, userId, leftAt: null },
    select: { id: true },
  });
  return Boolean(member);
}

/** POST /api/contacts — add/remove/block/unblock/report. */
export const POST = withApi(
  async ({ auth, body, ip }) => {
    const input = body!;
    const userId = auth!.userId;
    switch (input.action) {
      case "add": {
        // Resolve the target strictly by supported identifiers (cuid or @username).
        const target = await prisma.user.findFirst({
          where: input.userId
            ? { id: input.userId, deletedAt: null }
            : { username: input.username!, deletedAt: null },
          select: { id: true },
        });
        if (!target) {
          return NextResponse.json({ error: { code: "not_found", message: "User not found" } }, { status: 404 });
        }
        if (target.id === userId) {
          return NextResponse.json({ error: { code: "bad_request", message: "Cannot add yourself" } }, { status: 400 });
        }
        const existing = await prisma.contact.findUnique({
          where: { ownerId_contactId: { ownerId: userId, contactId: target.id } },
          select: { id: true },
        });
        if (existing) {
          return NextResponse.json(
            { error: { code: "already_contact", message: "This person is already in your contacts" } },
            { status: 409 }
          );
        }
        const firstName = input.firstName?.trim() || null;
        const lastName = input.lastName?.trim() || null;
        const alias = [firstName, lastName].filter(Boolean).join(" ") || null;
        const created = await prisma.contact.create({
          data: { ownerId: userId, contactId: target.id, firstName, lastName, alias },
          select: { id: true },
        });
        await audit(userId, "CONTACT_ADDED", { ip, targetId: target.id, targetType: "user" });
        return NextResponse.json({ ok: true, id: created.id });
      }
      case "update": {
        if (input.userId === userId) {
          return NextResponse.json({ error: { code: "bad_request", message: "Invalid contact" } }, { status: 400 });
        }
        const existing = await prisma.contact.findUnique({
          where: { ownerId_contactId: { ownerId: userId, contactId: input.userId } },
          select: { id: true, firstName: true, lastName: true },
        });
        if (!existing) {
          return NextResponse.json({ error: { code: "not_found", message: "Contact not found" } }, { status: 404 });
        }
        const firstName = input.firstName !== undefined ? input.firstName.trim() || null : existing.firstName;
        const lastName = input.lastName !== undefined ? input.lastName.trim() || null : existing.lastName;
        const alias = [firstName, lastName].filter(Boolean).join(" ") || null;
        await prisma.contact.update({
          where: { id: existing.id },
          data: { firstName, lastName, alias },
        });
        await audit(userId, "CONTACT_UPDATED", { ip, targetId: input.userId, targetType: "user" });
        return NextResponse.json({ ok: true });
      }
      case "remove": {
        await prisma.contact.deleteMany({ where: { ownerId: userId, contactId: input.userId } });
        await audit(userId, "CONTACT_REMOVED", { ip, targetId: input.userId, targetType: "user" });
        return NextResponse.json({ ok: true });
      }
      case "block": {
        if (input.userId === userId) {
          return NextResponse.json({ error: { code: "bad_request", message: "Cannot block yourself" } }, { status: 400 });
        }
        const target = await prisma.user.findFirst({ where: { id: input.userId, deletedAt: null }, select: { id: true } });
        if (!target) return NextResponse.json({ error: { code: "not_found", message: "User not found" } }, { status: 404 });
        await prisma.blockedUser.upsert({
          where: { blockerId_blockedId: { blockerId: userId, blockedId: input.userId } },
          update: { reason: input.reason },
          create: { blockerId: userId, blockedId: input.userId, reason: input.reason },
        });
        await audit(userId, "USER_BLOCKED", { ip, targetId: input.userId, targetType: "user" });
        return NextResponse.json({ ok: true });
      }
      case "unblock": {
        if (input.userId === userId) {
          return NextResponse.json({ error: { code: "bad_request", message: "Cannot unblock yourself" } }, { status: 400 });
        }
        await prisma.blockedUser.deleteMany({ where: { blockerId: userId, blockedId: input.userId } });
        await audit(userId, "USER_UNBLOCKED", { ip, targetId: input.userId, targetType: "user" });
        return NextResponse.json({ ok: true });
      }
      case "report": {
        const accessible = await canAccessReportTarget(userId, input.targetType, input.targetId);
        if (!accessible) {
          return NextResponse.json({ error: { code: "not_found", message: "Report target not found" } }, { status: 404 });
        }
        await prisma.report.create({
          data: {
            reporterId: userId,
            targetType: input.targetType,
            targetId: input.targetId,
            reason: input.reason,
          },
        });
        await audit(userId, "CONTENT_REPORTED", { ip, targetId: input.targetId, targetType: input.targetType });
        return NextResponse.json({ ok: true });
      }
    }
  },
  { auth: true, body: actionSchema }
);
