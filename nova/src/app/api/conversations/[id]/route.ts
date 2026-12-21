import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/server/security/api";
import { prisma } from "@/server/db";
import { audit } from "@/server/audit";
import { requireMembership, canEditConversation, isAdmin } from "@/server/policies/conversations";
import { updateConversationSchema, parseSettings, leaveConversation, assertAdmin } from "@/server/services/conversations";
import { getHub } from "@/server/realtime";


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
        user: { select: { id: true, displayName: true, username: true, avatarFileId: true, statusText: true } },
      },
    });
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
      members,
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
    const settings = parseSettings(m.conversation.settingsJson);
    await prisma.conversation.update({
      where: { id },
      data: {
        ...(input.title ? { title: input.title } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.avatarFileId ? { avatarFileId: input.avatarFileId } : {}),
        ...(input.slowModeSeconds !== undefined
          ? { settingsJson: JSON.stringify({ ...settings, slowModeSeconds: input.slowModeSeconds }) }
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
  async ({ auth, params }) => {
    const id = params.id!;
    const m = await requireMembership(id, auth!.userId);
    await leaveConversation(m, auth!.userId);
    const hub = getHub();
    hub?.publishToMembers(id, { type: "conversation:updated", conversationId: id, actorId: auth!.userId });
    return NextResponse.json({ ok: true });
  },
  { auth: true }
);

// Member settings (mute/pin/archive/folder) live in a dedicated route:
// PATCH /api/conversations/:id with ?member=1 is avoided — separate schema:
export const PUT = withApi(
  async ({ auth, body, params }) => {
    const id = params.id!;
    await requireMembership(id, auth!.userId);
    const input = body as unknown as {
      muted?: boolean; archived?: boolean; pinned?: boolean; folderId?: string | null;
    };
    const memberSettings = z.object({
      muted: z.boolean().optional(),
      archived: z.boolean().optional(),
      pinned: z.boolean().optional(),
      folderId: z.string().cuid().nullable().optional(),
    }).parse(input);
    await prisma.conversationMember.updateMany({
      where: { conversationId: id, userId: auth!.userId, leftAt: null },
      data: {
        ...(memberSettings.muted !== undefined ? { muted: memberSettings.muted } : {}),
        ...(memberSettings.archived !== undefined ? { archived: memberSettings.archived } : {}),
        ...(memberSettings.pinned !== undefined ? { pinned: memberSettings.pinned } : {}),
        ...(memberSettings.folderId !== undefined ? { folderId: memberSettings.folderId } : {}),
      },
    });
    return NextResponse.json({ ok: true });
  },
  { auth: true, rateLimit: "defaultApi" }
);

void isAdmin;
void assertAdmin;
