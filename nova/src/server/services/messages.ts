import { z } from "zod";
import { prisma } from "@/server/db";
import { ApiError } from "@/server/security/api";
import { audit } from "@/server/audit";
import { getHub } from "@/server/realtime";
import {
  canPost, isAdmin, messagePermissions, requireMembership, slowModeRemainingMs,
  type Membership,
} from "@/server/policies/conversations";
import { parseSettings } from "./conversations";
import { getEnv } from "@/lib/env";

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export const MESSAGE_TYPES = [
  "TEXT", "IMAGE", "VIDEO", "VOICE", "AUDIO", "DOCUMENT", "SYSTEM", "POLL", "CONTACT", "LOCATION", "CODE",
] as const;

export const sendMessageSchema = z.object({
  type: z.enum(MESSAGE_TYPES).default("TEXT"),
  content: z.string().max(20000).default(""),
  replyToId: z.string().cuid().optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
  attachmentIds: z.array(z.string().cuid()).max(10).default([]),
  scheduledFor: z.coerce.date().optional(),
});

export const editMessageSchema = z.object({ content: z.string().max(20000) });

export const reactSchema = z.object({ emoji: z.string().min(1).max(16) });

export const forwardSchema = z.object({
  targetConversationIds: z.array(z.string().cuid()).min(1).max(10),
});

export const listMessagesQuery = z.object({
  /** Cursor = seq of the oldest message currently loaded. */
  before: z.coerce.number().int().min(0).optional(),
  after: z.coerce.number().int().min(0).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

// ---------------------------------------------------------------------------
// Message serialization (entities & safe rendering data)
// ---------------------------------------------------------------------------

export interface SerializedMessage {
  id: string;
  seq: number;
  conversationId: string;
  type: string;
  content: string;
  replyToId: string | null;
  forwardFromId: string | null;
  payload: unknown;
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
  sender: { id: string; displayName: string; username: string; avatarFileId: string | null } | null;
  attachments: Array<{
    id: string; fileId: string; kind: string; name: string; size: number;
    mimeType: string; width: number | null; height: number | null; duration: number | null;
  }>;
  reactions: Array<{ emoji: string; count: number; userIds: string[] }>;
  replyPreview: { id: string; senderName: string; snippet: string } | null;
  state: "sent" | "delivered" | "read" | "failed";
  viewCount?: number;
  scheduledFor?: string | null;
}

type DbMessage = {
  id: string; seq: number; conversationId: string; type: string; content: string;
  replyToId: string | null; forwardFromId: string | null; payloadJson: string | null;
  createdAt: Date; editedAt: Date | null; deletedAt: Date | null; viewCount: number;
  scheduledFor: Date | null;
  sender: { id: string; displayName: string; username: string; avatarFileId: string | null } | null;
  attachments: Array<{ id: string; fileId: string; kind: string; name: string; size: number; mimeType: string; width: number | null; height: number | null; duration: number | null }>;
  reactions: Array<{ emoji: string; userId: string }>;
  replyTo: { id: string; content: string; sender: { displayName: string } | null } | null;
};

export function serializeMessage(m: DbMessage, extra?: { state?: SerializedMessage["state"] }): SerializedMessage {
  const reactionMap = new Map<string, { count: number; userIds: string[] }>();
  for (const r of m.reactions) {
    const entry = reactionMap.get(r.emoji) ?? { count: 0, userIds: [] };
    entry.count += 1;
    entry.userIds.push(r.userId);
    reactionMap.set(r.emoji, entry);
  }
  return {
    id: m.id,
    seq: m.seq,
    conversationId: m.conversationId,
    type: m.deletedAt ? "SYSTEM" : m.type,
    content: m.deletedAt ? "" : m.content,
    replyToId: m.replyToId,
    forwardFromId: m.forwardFromId,
    payload: m.payloadJson ? safeParse(m.payloadJson) : null,
    createdAt: m.createdAt.toISOString(),
    editedAt: m.editedAt?.toISOString() ?? null,
    deletedAt: m.deletedAt?.toISOString() ?? null,
    sender: m.sender
      ? { id: m.sender.id, displayName: m.sender.displayName, username: m.sender.username, avatarFileId: m.sender.avatarFileId }
      : null,
    attachments: m.deletedAt ? [] : m.attachments,
    reactions: [...reactionMap.entries()].map(([emoji, v]) => ({ emoji, ...v })),
    replyPreview: m.replyTo
      ? { id: m.replyTo.id, senderName: m.replyTo.sender?.displayName ?? "Unknown", snippet: m.replyTo.content.slice(0, 140) }
      : null,
    state: extra?.state ?? "sent",
    viewCount: m.viewCount,
    scheduledFor: m.scheduledFor?.toISOString() ?? null,
  };
}

function safeParse(json: string): unknown {
  try { return JSON.parse(json); } catch { return null; }
}

async function computeMessageState(messageId: string, senderId: string | null, viewerId: string): Promise<SerializedMessage["state"]> {
  if (!senderId || senderId !== viewerId) return "sent";
  const [reads, deliveries] = await Promise.all([
    prisma.messageReadReceipt.count({ where: { messageId } }),
    prisma.messageDeliveryReceipt.count({ where: { messageId } }),
  ]);
  if (reads > 0) return "read";
  if (deliveries > 0) return "delivered";
  return "sent";
}

// ---------------------------------------------------------------------------
// Message operations
// ---------------------------------------------------------------------------

export async function listMessages(
  conversationId: string,
  userId: string,
  query: z.infer<typeof listMessagesQuery>
): Promise<{ messages: SerializedMessage[]; hasMore: boolean }> {
  const m = await requireMembership(conversationId, userId);
  const where = {
    conversationId,
    // Scheduled messages are visible only to their author until published
    OR: [
      { scheduledFor: null },
      { senderId: userId },
    ],
    ...(query.before ? { seq: { lt: query.before } } : {}),
    ...(query.after ? { seq: { gt: query.after } } : {}),
  };
  const rows = await prisma.message.findMany({
    where,
    orderBy: { seq: query.after ? "asc" : "desc" },
    take: query.limit + 1,
    include: {
      sender: { select: { id: true, displayName: true, username: true, avatarFileId: true } },
      attachments: true,
      reactions: { select: { emoji: true, userId: true } },
      replyTo: { select: { id: true, content: true, sender: { select: { displayName: true } } } },
    },
  });
  const hasMore = rows.length > query.limit;
  const page = hasMore ? rows.slice(0, query.limit) : rows;
  const messages: SerializedMessage[] = [];
  for (const row of page) {
    const state = await computeMessageState(row.id, row.senderId, userId);
    messages.push(serializeMessage(row as unknown as DbMessage, { state }));
  }
  void m;
  return { messages: query.after ? messages : messages.reverse(), hasMore };
}

export async function sendMessage(
  conversationId: string,
  userId: string,
  input: z.infer<typeof sendMessageSchema>
): Promise<SerializedMessage> {
  const m = await requireMembership(conversationId, userId);
  if (!canPost(m)) throw new ApiError(403, "forbidden", "Only administrators can post in this channel");

  // Slow mode
  const settings = parseSettings(m.conversation.settingsJson);
  if (settings.slowModeSeconds && settings.slowModeSeconds > 0) {
    const last = await prisma.message.findFirst({
      where: { conversationId, senderId: userId, deletedAt: null },
      orderBy: { seq: "desc" },
      select: { createdAt: true },
    });
    const remaining = slowModeRemainingMs(m, settings, last?.createdAt ?? null);
    if (remaining > 0) {
      throw new ApiError(429, "slow_mode", `Slow mode: wait ${Math.ceil(remaining / 1000)}s`, { retryAfterMs: remaining });
    }
  }

  // Reply target must belong to the same conversation
  if (input.replyToId) {
    const replyTo = await prisma.message.findFirst({
      where: { id: input.replyToId, conversationId },
      select: { id: true },
    });
    if (!replyTo) throw new ApiError(400, "bad_request", "Invalid reply target");
  }

  // Attachments must reference files the user owns (validated below, after the
  // message row exists so attachment rows can reference it).
  if (input.attachmentIds.length > 0) {
    const files = await prisma.fileAsset.findMany({
      where: { id: { in: input.attachmentIds }, ownerId: userId, deletedAt: null, scanStatus: { not: "FLAGGED" } },
      select: { id: true },
    });
    if (files.length !== input.attachmentIds.length) {
      throw new ApiError(400, "bad_request", "Invalid or unscanned attachment reference");
    }
  }

  // Global message ordering: seq is allocated inside a transaction
  const message = await prisma.$transaction(async (tx) => {
    const max = await tx.message.aggregate({ _max: { seq: true } });
    return tx.message.create({
      data: {
        conversationId,
        senderId: userId,
        seq: (max._max.seq ?? 0) + 1,
        type: input.type,
        content: input.content,
        payloadJson: input.payload ? JSON.stringify(input.payload) : null,
        replyToId: input.replyToId,
        scheduledFor: input.scheduledFor ?? null,
        publishedAt: input.scheduledFor ? null : new Date(),
      },
      include: messageInclude,
    });
  });

  // Bind attachments (files were ownership-validated above)
  if (input.attachmentIds.length > 0) {
    const uniqueIds = [...new Set(input.attachmentIds)];
    const files = await prisma.fileAsset.findMany({
      where: { id: { in: uniqueIds }, ownerId: userId },
      select: { id: true, mimeType: true, name: true, size: true, width: true, height: true, duration: true },
    });
    await prisma.messageAttachment.createMany({
      data: files.map((f) => ({
        messageId: message.id,
        fileId: f.id,
        kind: kindFromMime(f.mimeType),
        name: f.name.slice(0, 255),
        size: f.size,
        mimeType: f.mimeType,
        width: f.width,
        height: f.height,
        duration: f.duration,
      })),
      
    });
  }

  await prisma.conversation.update({
    where: { id: conversationId },
    data: { lastMessageAt: new Date() },
  });
  await prisma.conversationMember.updateMany({
    where: { conversationId, userId },
    data: { lastReadSeq: message.seq },
  });

  const serialized = serializeMessage(message as unknown as DbMessage, { state: "sent" });

  // Real-time fan-out to all member devices (except sender's other tabs see it too)
  const hub = getHub();
  if (hub && !input.scheduledFor) {
    await hub.publishToMembers(conversationId, {
      type: "message:new",
      message: serialized,
      conversationId,
    });
    // Notification fan-out for members with conversation open elsewhere is
    // handled client-side from message:new; muted members filter locally and
    // server-side notification records are created below.
  }

  if (!input.scheduledFor) {
    await createNotifications(m, message.id);
  }
  return serialized;
}

const messageInclude = {
  sender: { select: { id: true, displayName: true, username: true, avatarFileId: true } },
  attachments: true,
  reactions: { select: { emoji: true, userId: true } },
  replyTo: { select: { id: true, content: true, sender: { select: { displayName: true } } } },
} as const;

function kindFromMime(mime: string): string {
  if (mime.startsWith("image/")) return "IMAGE";
  if (mime.startsWith("video/")) return "VIDEO";
  if (mime.startsWith("audio/")) return "AUDIO";
  return "DOCUMENT";
}

async function createNotifications(m: Membership, messageId: string): Promise<void> {
  const members = await prisma.conversationMember.findMany({
    where: { conversationId: m.conversation.id, leftAt: null, muted: false },
    select: { userId: true, notifJson: true, conversation: { select: { title: true, type: true } } },
  });
  const msg = await prisma.message.findUnique({
    where: { id: messageId },
    select: { content: true, sender: { select: { id: true, displayName: true } } },
  });
  if (!msg) return;
  const title =
    m.conversation.type === "PRIVATE"
      ? msg.sender?.displayName ?? "New message"
      : `${m.conversation.title ?? "Group"} · ${msg.sender?.displayName ?? "New message"}`;
  // Preview only for non-private conversations to reduce sensitive exposure in
  // notification surfaces (see docs/security.md § Notifications).
  const body =
    m.conversation.type === "PRIVATE"
      ? "You have a new message"
      : msg.content ? msg.content.slice(0, 80) : "New message";
  const rows = members
    .filter((mem) => mem.userId !== msg.sender?.id)
    .map((mem) => ({
      userId: mem.userId,
      type: "MESSAGE",
      title,
      body,
      dataJson: JSON.stringify({ conversationId: m.conversation.id, messageId }),
    }));
  if (rows.length > 0) {
    await prisma.notification.createMany({ data: rows });
    const hub = getHub();
    if (hub) {
      for (const row of rows) {
        hub.publishToUser(row.userId, { type: "notification", notification: { title: row.title, body: row.body, ...JSON.parse(row.dataJson) } });
      }
    }
  }
}

export async function editMessage(messageId: string, userId: string, content: string): Promise<SerializedMessage> {
  const msg = await prisma.message.findUnique({
    where: { id: messageId },
    include: { conversation: { select: { id: true, type: true } } },
  });
  if (!msg || msg.deletedAt) throw new ApiError(404, "not_found", "Message not found");
  const m = await requireMembership(msg.conversationId, userId);
  const perms = messagePermissions(m, userId, { senderId: msg.senderId });
  if (!perms.edit) throw new ApiError(403, "forbidden", "Only the sender can edit a message");

  const prev = await prisma.message.update({
    where: { id: messageId },
    data: { content, editedAt: new Date() },
    include: messageInclude,
  });
  await prisma.messageEdit.create({
    data: { messageId, editorId: userId, prevContent: msg.content, newContent: content },
  });
  const serialized = serializeMessage(prev as unknown as DbMessage);
  const hub = getHub();
  hub?.publishToMembers(msg.conversationId, { type: "message:updated", message: serialized, conversationId: msg.conversationId });
  return serialized;
}

export async function deleteMessage(messageId: string, userId: string, forAll: boolean): Promise<void> {
  const msg = await prisma.message.findUnique({
    where: { id: messageId },
    include: { conversation: { select: { id: true } } },
  });
  if (!msg || msg.deletedAt) throw new ApiError(404, "not_found", "Message not found");
  const m = await requireMembership(msg.conversationId, userId);
  const perms = messagePermissions(m, userId, { senderId: msg.senderId });
  if (!perms.delete) throw new ApiError(403, "forbidden", "Not allowed to delete this message");

  await prisma.message.update({
    where: { id: messageId },
    data: { deletedAt: new Date(), deletedForAll: forAll },
  });
  const hub = getHub();
  hub?.publishToMembers(msg.conversationId, {
    type: "message:deleted",
    messageId,
    conversationId: msg.conversationId,
  });
}

export async function toggleReaction(messageId: string, userId: string, emoji: string): Promise<void> {
  const msg = await prisma.message.findUnique({
    where: { id: messageId },
    select: { id: true, conversationId: true, deletedAt: true },
  });
  if (!msg || msg.deletedAt) throw new ApiError(404, "not_found", "Message not found");
  await requireMembership(msg.conversationId, userId);
  const existing = await prisma.messageReaction.findUnique({
    where: { messageId_userId_emoji: { messageId, userId, emoji } },
  });
  if (existing) {
    await prisma.messageReaction.delete({ where: { id: existing.id } });
  } else {
    await prisma.messageReaction.create({ data: { messageId, userId, emoji } });
  }
  const reactions = await prisma.messageReaction.findMany({
    where: { messageId },
    select: { emoji: true, userId: true },
  });
  const hub = getHub();
  hub?.publishToMembers(msg.conversationId, {
    type: "message:reactions",
    messageId,
    conversationId: msg.conversationId,
    reactions,
  });
}

export async function pinMessage(messageId: string, userId: string, pinned: boolean): Promise<void> {
  const msg = await prisma.message.findUnique({
    where: { id: messageId },
    select: { id: true, conversationId: true, senderId: true, deletedAt: true },
  });
  if (!msg || msg.deletedAt) throw new ApiError(404, "not_found", "Message not found");
  const m = await requireMembership(msg.conversationId, userId);
  const perms = messagePermissions(m, userId, { senderId: msg.senderId });
  if (!perms.pin) throw new ApiError(403, "forbidden", "Not allowed to pin in this conversation");
  await prisma.message.update({
    where: { id: messageId },
    data: { pinnedAt: pinned ? new Date() : null },
  });
  const hub = getHub();
  hub?.publishToMembers(msg.conversationId, {
    type: "message:updated",
    messageId,
    conversationId: msg.conversationId,
    pinned,
  });
}

export async function forwardMessages(messageIds: string[], targetConversationIds: string[], userId: string): Promise<number> {
  let count = 0;
  for (const target of targetConversationIds) {
    const m = await requireMembership(target, userId);
    if (!canPost(m)) throw new ApiError(403, "forbidden", "Cannot post in target conversation");
    for (const mid of messageIds) {
      const src = await prisma.message.findUnique({
        where: { id: mid },
        include: { attachments: true },
      });
      if (!src || src.deletedAt) continue;
      // Authorization: sender can forward their own; others need membership of
      // the source conversation.
      if (src.senderId !== userId) {
        await requireMembership(src.conversationId, userId);
      }
      await prisma.message.create({
        data: {
          conversationId: target,
          senderId: userId,
          seq: (await prisma.message.aggregate({ _max: { seq: true } }))._max.seq! + 1,
          type: src.type,
          content: src.content,
          payloadJson: src.payloadJson,
          forwardFromId: src.id,
        },
      });
      count++;
    }
    const hub = getHub();
    hub?.publishToMembers(target, { type: "conversation:updated", conversationId: target, actorId: userId });
  }
  return count;
}

// ---------------------------------------------------------------------------
// Publishing scheduled messages (background job — runs from the queue)
// ---------------------------------------------------------------------------

export async function publishScheduledMessages(): Promise<number> {
  const due = await prisma.message.findMany({
    where: { scheduledFor: { lte: new Date() }, publishedAt: null, deletedAt: null },
    take: 50,
  });
  let count = 0;
  for (const msg of due) {
    await prisma.message.update({
      where: { id: msg.id },
      data: { publishedAt: new Date() },
    });
    await prisma.conversation.update({
      where: { id: msg.conversationId },
      data: { lastMessageAt: new Date() },
    });
    const full = await prisma.message.findUnique({ where: { id: msg.id }, include: messageInclude });
    if (full) {
      const hub = getHub();
      const serialized = serializeMessage(full as unknown as DbMessage, { state: "sent" });
      hub?.publishToMembers(msg.conversationId, { type: "message:new", message: serialized, conversationId: msg.conversationId });
    }
    count++;
  }
  return count;
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

export async function searchMessages(userId: string, q: string, opts: { conversationId?: string; senderId?: string; type?: string; from?: Date; to?: Date } = {}) {
  const trimmed = q.trim().slice(0, 200);
  if (!trimmed) return [];
  // SQLite: LIKE-based search (case-insensitive for ASCII). Production
  // PostgreSQL uses tsvector/GIN — documented in docs/deployment.md.
  const memberships = await prisma.conversationMember.findMany({
    where: { userId, leftAt: null },
    select: { conversationId: true },
  });
  const convIds = opts.conversationId
    ? memberships.some((m) => m.conversationId === opts.conversationId)
      ? [opts.conversationId]
      : []
    : memberships.map((m) => m.conversationId);
  if (convIds.length === 0) return [];
  const rows = await prisma.message.findMany({
    where: {
      conversationId: { in: convIds },
      deletedAt: null,
      content: { contains: trimmed },
      ...(opts.senderId ? { senderId: opts.senderId } : {}),
      ...(opts.type ? { type: opts.type } : {}),
      ...(opts.from || opts.to
        ? { createdAt: { ...(opts.from ? { gte: opts.from } : {}), ...(opts.to ? { lte: opts.to } : {}) } }
        : {}),
    },
    orderBy: { seq: "desc" },
    take: 50,
    include: {
      sender: { select: { id: true, displayName: true, username: true, avatarFileId: true } },
      conversation: { select: { id: true, type: true, title: true } },
    },
  });
  return rows.map((r) => ({
    id: r.id,
    seq: r.seq,
    conversationId: r.conversationId,
    conversationType: r.conversation.type,
    conversationTitle: r.conversation.title,
    type: r.type,
    snippet: r.content.slice(0, 160),
    createdAt: r.createdAt.toISOString(),
    sender: r.sender ? { id: r.sender.id, displayName: r.sender.displayName, username: r.sender.username } : null,
  }));
}
