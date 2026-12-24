import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/server/security/api";
import { prisma } from "@/server/db";
import {
  createPrivateConversation, createGroupOrChannel, parseSettings,
} from "@/server/services/conversations";

/** GET /api/conversations — the caller's conversation list with previews. */
export const GET = withApi(
  async ({ auth, req }) => {
    const url = new URL(req.url);
    const filter = url.searchParams.get("filter"); // all | private | groups | channels | archived | unread
    const memberships = await prisma.conversationMember.findMany({
      where: {
        userId: auth!.userId,
        leftAt: null,
        conversation: { deletedAt: null },
        ...(filter === "archived" ? { archived: true } : { archived: false }),
      },
      include: {
        conversation: {
          select: {
            id: true, type: true, title: true, avatarFileId: true, description: true,
            settingsJson: true, lastMessageAt: true,
          },
        },
      },
    });

    const conversations = await Promise.all(
      memberships
        .filter((m) => {
          if (filter === "private") return m.conversation.type === "PRIVATE";
          if (filter === "groups") return m.conversation.type === "GROUP";
          if (filter === "channels") return m.conversation.type === "CHANNEL";
          return true;
        })
        .map(async (m) => {
          const lastMessage = await prisma.message.findFirst({
            where: {
              conversationId: m.conversationId,
              deletedAt: null,
              OR: [
                { scheduledFor: null },
                { publishedAt: { not: null } },
                { senderId: auth!.userId },
              ],
            },
            orderBy: { seq: "desc" },
            select: { id: true, content: true, type: true, createdAt: true, sender: { select: { displayName: true } } },
          });
          const unread = await prisma.message.count({
            where: {
              conversationId: m.conversationId,
              deletedAt: null,
              seq: { gt: m.lastReadSeq },
              senderId: { not: auth!.userId },
              OR: [{ scheduledFor: null }, { publishedAt: { not: null } }],
            },
          });
          const peer =
            m.conversation.type === "PRIVATE"
              ? await prisma.conversationMember.findFirst({
                  where: { conversationId: m.conversationId, userId: { not: auth!.userId }, leftAt: null },
                  select: { user: { select: { id: true, displayName: true, username: true, avatarFileId: true, statusText: true } } },
                })
              : null;
          const memberCount = await prisma.conversationMember.count({
            where: { conversationId: m.conversationId, leftAt: null },
          });
          const pinnedMsg = await prisma.message.findFirst({
            where: {
              conversationId: m.conversationId,
              pinnedAt: { not: null },
              deletedAt: null,
              OR: [
                { scheduledFor: null },
                { publishedAt: { not: null } },
                { senderId: auth!.userId },
              ],
            },
            orderBy: { seq: "desc" },
            select: { id: true, content: true },
          });
          return {
            id: m.conversation.id,
            type: m.conversation.type,
            title: m.conversation.type === "PRIVATE" ? peer?.user.displayName ?? "Unknown" : m.conversation.title,
            avatarFileId: m.conversation.type === "PRIVATE" ? peer?.user.avatarFileId ?? null : m.conversation.avatarFileId,
            peer: peer?.user ?? null,
            description: m.conversation.description,
            settings: parseSettings(m.conversation.settingsJson),
            role: m.role,
            muted: m.muted,
            archived: m.archived,
            pinned: m.pinned,
            folderId: m.folderId,
            memberCount,
            unreadCount: unread,
            lastReadSeq: m.lastReadSeq,
            lastMessageAt: (lastMessage?.createdAt ?? m.conversation.lastMessageAt)?.toISOString() ?? null,
            lastMessage: lastMessage
              ? {
                  id: lastMessage.id,
                  snippet: lastMessage.content.slice(0, 120) || lastMessage.type,
                  senderName: lastMessage.sender?.displayName ?? null,
                }
              : null,
            pinnedMessage: pinnedMsg ? { id: pinnedMsg.id, snippet: pinnedMsg.content.slice(0, 120) } : null,
          };
        })
    );

    conversations.sort((a, b) => (b.lastMessageAt ?? "").localeCompare(a.lastMessageAt ?? ""));

    if (filter === "unread") {
      return NextResponse.json({ conversations: conversations.filter((c) => c.unreadCount > 0) });
    }
    return NextResponse.json({ conversations });
  },
  { auth: true }
);

const createSchema = z.object({
  type: z.enum(["PRIVATE", "GROUP", "CHANNEL"]),
  peerUserId: z.string().cuid().optional(),
  title: z.string().trim().min(1).max(100).optional(),
  description: z.string().trim().max(500).default(""),
  memberIds: z.array(z.string().cuid()).max(100).optional(),
});

export const POST = withApi(
  async ({ auth, body }) => {
    const input = body!;
    if (input.type === "PRIVATE") {
      const conversationId = await createPrivateConversation(auth!.userId, input.peerUserId!);
      return NextResponse.json({ conversationId });
    }
    const conversationId = await createGroupOrChannel(
      auth!.userId,
      input.type,
      input.title!,
      input.description,
      input.memberIds ?? []
    );
    return NextResponse.json({ conversationId });
  },
  { auth: true, body: createSchema, rateLimit: "conversationCreate", userRateLimit: "conversationCreate" }
);
