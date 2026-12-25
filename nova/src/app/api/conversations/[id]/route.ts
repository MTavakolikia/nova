import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/server/security/api";
import { prisma } from "@/server/db";
import { audit } from "@/server/audit";
import { requireMembership, canEditConversation } from "@/server/policies/conversations";
import { updateConversationSchema, parseSettings, leaveConversation } from "@/server/services/conversations";
import { getHub } from "@/server/realtime";
import { visibleAvatarMap } from "@/server/security/privacy";
import { jsonInput } from "@/server/json";


/** GET /api/conversations/:id — conversation detail + members. */
export const GET = withApi(
  async ({ auth, req, params }) => {
    const id = params.id!;
    const m = await requireMembership(id, auth!.userId);
    const members = await prisma.conversationMember.findMany({
      where: { conversationId: id, leftAt: null },
      orderBy: { joinedAt: "asc" },
      select: {
        id: true, role: true, joinedAt: true,
        user: {
          select: {
            id: true, displayName: true, username: true, avatarFileId: true,
            statusText: true, privacyJson: true,
          },
        },
      },
    });
    const avatarMap = await visibleAvatarMap(auth!.userId, members.map((mem) => mem.user));
    return NextResponse.json({
      conversation: {
        id: m.conversation.id,
        type: m.conversation.type,
        title: m.conversation.title,
        description: m.conversation.description,
        avatarFileId: m.conversation.avatarFileId,
        settings: parseSettings(m.conversation.settingsJson),
        createdAt: m.conversation.lastMessageAt,
      },
      me: {
        role: m.role, muted: m.muted, archived: m.archived, pinned: m.pinned,
        folderId: m.folderId, lastReadSeq: m.lastReadSeq,
      },
      members: members.map((mem) => ({
        id: mem.id,
        role: mem.role,
        joinedAt: mem.joinedAt,
        user: {
          id: mem.user.id,
          displayName: mem.user.displayName,
          username: mem.user.username,
          avatarFileId: avatarMap.get(mem.user.id) ?? null,
          statusText: mem.user.statusText,
        },
      })),
    });
  },
  { auth: true }
);

/** PATCH /api/conversations/:id — edit title/description/avatar/settings. */
export const PATCH = withApi(
  async ({ auth, body, params, ip }) => {
    const id = params.id!;
    const m = await requireMembership(id, auth!.userId);
    if (!canEditConversation(m)) {
      return NextResponse.json({ error: { code: "forbidden", message: "Administrator permission required" } }, { status: 403 });
    }
    const input = body!;
    if (input.avatarFileId) {
      const file = await prisma.fileAsset.findFirst({
        where: {
          id: input.avatarFileId,
          ownerId: auth!.userId,
          deletedAt: null,
          scanStatus: { not: "FLAGGED" },
        },
        select: { id: true },
      });
      if (!file) {
        return NextResponse.json({ error: { code: "bad_request", message: "Invalid avatar file" } }, { status: 400 });
      }
    }
    const settings = parseSettings(m.conversation.settingsJson);
    await prisma.conversation.update({
      where: { id },
      data: {
        ...(input.title ? { title: input.title } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.avatarFileId ? { avatarFileId: input.avatarFileId } : {}),
        ...(input.slowModeSeconds !== undefined
          ? { settingsJson: jsonInput({ ...settings, slowModeSeconds: input.slowModeSeconds }) }
          : {}),
      },
    });
    await audit(auth!.userId, "CONVERSATION_UPDATED", { targetId: id, targetType: "conversation", ip });
    const hub = getHub();
    hub?.publishToMembers(id, { type: "conversation:updated", conversationId: id, actorId: auth!.userId });
    return NextResponse.json({ ok: true });
  },
  { auth: true, body: updateConversationSchema }
);

/** DELETE /api/conversations/:id — leave the conversation. */
export const DELETE = withApi(
  async ({ auth, params, ip }) => {
    const id = params.id!;
    const m = await requireMembership(id, auth!.userId);
    await leaveConversation(m, auth!.userId);
    await audit(auth!.userId, "CONVERSATION_LEFT", { targetId: id, targetType: "conversation", ip });
    const hub = getHub();
    hub?.publishToMembers(id, { type: "conversation:updated", conversationId: id, actorId: auth!.userId });
    return NextResponse.json({ ok: true });
  },
  { auth: true }
);

// Member settings (mute/pin/archive/folder) live in a dedicated route:
// PATCH /api/conversations/:id with ?member=1 is avoided — separate schema:
const memberSettingsSchema = z.object({
  muted: z.boolean().optional(),
  archived: z.boolean().optional(),
  pinned: z.boolean().optional(),
  folderId: z.string().cuid().nullable().optional(),
});

export const PUT = withApi(
  async ({ auth, body, params, ip }) => {
    const id = params.id!;
    await requireMembership(id, auth!.userId);
    const input = body!;
    if (input.folderId) {
      const folder = await prisma.chatFolder.findFirst({
        where: { id: input.folderId, userId: auth!.userId },
        select: { id: true },
      });
      if (!folder) {
        return NextResponse.json({ error: { code: "bad_request", message: "Invalid folder" } }, { status: 400 });
      }
    }
    await prisma.conversationMember.updateMany({
      where: { conversationId: id, userId: auth!.userId, leftAt: null },
      data: {
        ...(input.muted !== undefined ? { muted: input.muted } : {}),
        ...(input.archived !== undefined ? { archived: input.archived } : {}),
        ...(input.pinned !== undefined ? { pinned: input.pinned } : {}),
        ...(input.folderId !== undefined ? { folderId: input.folderId } : {}),
      },
    });
    await audit(auth!.userId, "CONVERSATION_MEMBER_UPDATED", {
      targetId: id,
      targetType: "conversation",
      ip,
      meta: { keys: Object.keys(input) },
    });
    return NextResponse.json({ ok: true });
  },
  { auth: true, rateLimit: "defaultApi", body: memberSettingsSchema }
);
