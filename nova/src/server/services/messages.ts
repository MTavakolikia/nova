import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db";
import { ApiError } from "@/server/security/api";
import { getHub } from "@/server/realtime";
import { canPost, messagePermissions, requireMembership, slowModeRemainingMs } from "@/server/policies/conversations";
import { parseSettings } from "./conversations";
import { visibleAvatarMap } from "@/server/security/privacy";
import { jsonInput, parseJsonObject } from "@/server/json";
import { parseRichText, sanitizeMessageEntities, type MessageEntity } from "@/shared/text/rich-text";
import { sendPushToUser } from "./push";

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export const MESSAGE_TYPES = [
  "TEXT", "IMAGE", "VIDEO", "VOICE", "AUDIO", "DOCUMENT", "SYSTEM", "POLL", "QUIZ", "CHECKLIST",
  "CONTACT", "LOCATION", "CODE",
] as const;

export const pollInputSchema = z
  .object({
    question: z.string().trim().min(1).max(300),
    options: z.array(z.string().trim().min(1).max(100)).min(2).max(10),
    anonymous: z.boolean().default(true),
    allowMultiple: z.boolean().default(false),
    quiz: z.boolean().default(false),
    correctIndex: z.number().int().min(0).max(9).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.quiz && value.correctIndex === undefined) {
      ctx.addIssue({ code: "custom", message: "Quiz requires a correct option" });
    }
    if (value.quiz && value.correctIndex !== undefined && value.correctIndex >= value.options.length) {
      ctx.addIssue({ code: "custom", message: "Correct option index is out of range" });
    }
  });

export const checklistInputSchema = z.object({
  title: z.string().trim().max(200).default(""),
  items: z.array(z.string().trim().min(1).max(200)).min(1).max(50),
});

export const sendMessageSchema = z.object({
  type: z.enum(MESSAGE_TYPES).default("TEXT"),
  content: z.string().max(20000).default(""),
  replyToId: z.string().cuid().optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
  poll: pollInputSchema.optional(),
  checklist: checklistInputSchema.optional(),
  attachmentIds: z.array(z.string().cuid()).max(10).default([]),
  scheduledFor: z.coerce.date().optional(),
  /** Silent messages are delivered without notification sound/push. */
  silent: z.boolean().optional(),
});

export const voteSchema = z.object({ optionId: z.string().cuid() });
export const checklistToggleSchema = z.object({ itemId: z.string().cuid(), done: z.boolean().optional() });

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

export interface SerializedPollOption {
  id: string;
  text: string;
  orderIdx: number;
  votes: number;
  isCorrect?: boolean;
}

export interface SerializedPoll {
  id: string;
  kind: "POLL" | "QUIZ";
  question: string;
  anonymous: boolean;
  allowMultiple: boolean;
  closed: boolean;
  closedAt: string | null;
  totalVotes: number;
  myVotes: string[];
  options: SerializedPollOption[];
}

export interface SerializedChecklistItem {
  id: string;
  text: string;
  orderIdx: number;
  done: boolean;
  doneById: string | null;
  doneAt: string | null;
}

export interface SerializedChecklist {
  id: string;
  title: string;
  items: SerializedChecklistItem[];
}

export interface SerializedMessage {
  id: string;
  seq: number;
  conversationId: string;
  type: string;
  content: string;
  entities: MessageEntity[];
  poll: SerializedPoll | null;
  checklist: SerializedChecklist | null;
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
  pinned?: boolean;
  viewCount?: number;
  scheduledFor?: string | null;
  silent?: boolean;
}

type DbMessage = {
  id: string; seq: number; conversationId: string; type: string; content: string;
  entitiesJson: Prisma.JsonValue;
  replyToId: string | null; forwardFromId: string | null; payloadJson: Prisma.JsonValue | null;
  createdAt: Date; editedAt: Date | null; deletedAt: Date | null; viewCount: number;
  pinnedAt?: Date | null;
  scheduledFor: Date | null;
  silent?: boolean;
  sender: { id: string; displayName: string; username: string; avatarFileId: string | null } | null;
  attachments: Array<{ id: string; fileId: string; kind: string; name: string; size: number; mimeType: string; width: number | null; height: number | null; duration: number | null }>;
  reactions: Array<{ emoji: string; userId: string }>;
  replyTo: { id: string; content: string; sender: { displayName: string } | null } | null;
  poll?: {
    id: string; kind: string; question: string; anonymous: boolean; allowMultiple: boolean;
    closedAt: Date | null;
    options: Array<{ id: string; text: string; orderIdx: number; isCorrect: boolean }>;
    votes: Array<{ optionId: string; userId: string }>;
  } | null;
  checklist?: {
    id: string; title: string;
    items: Array<{ id: string; text: string; orderIdx: number; done: boolean; doneById: string | null; doneAt: Date | null }>;
  } | null;
};

function serializePoll(m: DbMessage, viewerId?: string): SerializedPoll | null {
  if (!m.poll || m.deletedAt) return null;
  const poll = m.poll;
  const votes = poll.votes ?? [];
  const voters = new Set(votes.map((v) => v.userId));
  const myVotes = viewerId ? votes.filter((v) => v.userId === viewerId).map((v) => v.optionId) : [];
  const isQuiz = poll.kind === "QUIZ";
  // Quiz answers stay hidden until the viewer has answered or the poll closed.
  const revealCorrect = !isQuiz || Boolean(poll.closedAt) || myVotes.length > 0;
  const counts = new Map<string, number>();
  for (const vote of votes) counts.set(vote.optionId, (counts.get(vote.optionId) ?? 0) + 1);
  return {
    id: poll.id,
    kind: isQuiz ? "QUIZ" : "POLL",
    question: poll.question,
    anonymous: poll.anonymous,
    allowMultiple: poll.allowMultiple,
    closed: Boolean(poll.closedAt),
    closedAt: poll.closedAt?.toISOString() ?? null,
    totalVotes: voters.size,
    myVotes,
    options: [...poll.options]
      .sort((a, b) => a.orderIdx - b.orderIdx)
      .map((option) => ({
        id: option.id,
        text: option.text,
        orderIdx: option.orderIdx,
        votes: counts.get(option.id) ?? 0,
        ...(revealCorrect ? { isCorrect: option.isCorrect } : {}),
      })),
  };
}

function serializeChecklist(m: DbMessage): SerializedChecklist | null {
  if (!m.checklist || m.deletedAt) return null;
  return {
    id: m.checklist.id,
    title: m.checklist.title,
    items: [...m.checklist.items]
      .sort((a, b) => a.orderIdx - b.orderIdx)
      .map((item) => ({
        id: item.id,
        text: item.text,
        orderIdx: item.orderIdx,
        done: item.done,
        doneById: item.doneById,
        doneAt: item.doneAt?.toISOString() ?? null,
      })),
  };
}

export function serializeMessage(
  m: DbMessage,
  extra?: { state?: SerializedMessage["state"]; viewerId?: string }
): SerializedMessage {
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
    entities: m.deletedAt ? [] : sanitizeMessageEntities(m.entitiesJson, m.content.length),
    poll: serializePoll(m, extra?.viewerId),
    checklist: serializeChecklist(m),
    replyToId: m.replyToId,
    forwardFromId: m.forwardFromId,
    payload: m.payloadJson ?? null,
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
    pinned: Boolean(m.pinnedAt),
    viewCount: m.viewCount,
    scheduledFor: m.scheduledFor?.toISOString() ?? null,
    silent: Boolean(m.silent),
  };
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
      { publishedAt: { not: null } },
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
      sender: { select: { id: true, displayName: true, username: true, avatarFileId: true, privacyJson: true } },
      attachments: true,
      reactions: { select: { emoji: true, userId: true } },
      replyTo: { select: { id: true, content: true, sender: { select: { displayName: true } } } },
      poll: { include: { options: true, votes: true } },
      checklist: { include: { items: true } },
    },
  });
  const hasMore = rows.length > query.limit;
  const page = hasMore ? rows.slice(0, query.limit) : rows;
  const avatarMap = await visibleAvatarMap(
    userId,
    page
      .filter((r) => r.sender !== null)
      .map((r) => r.sender!)
  );
  const messages: SerializedMessage[] = [];
  for (const row of page) {
    const state = await computeMessageState(row.id, row.senderId, userId);
    const safeRow = row.sender
      ? { ...row, sender: { ...row.sender, avatarFileId: avatarMap.get(row.sender.id) ?? null } }
      : row;
    messages.push(serializeMessage(safeRow as unknown as DbMessage, { state, viewerId: userId }));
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

  // Reply target must belong to the same conversation and be visible to the
  // sender (unpublished scheduled messages of others stay hidden).
  if (input.replyToId) {
    const replyTo = await prisma.message.findFirst({
      where: {
        id: input.replyToId,
        conversationId,
        deletedAt: null,
        OR: [
          { scheduledFor: null },
          { publishedAt: { not: null } },
          { senderId: userId },
        ],
      },
      select: { id: true },
    });
    if (!replyTo) throw new ApiError(400, "bad_request", "Invalid reply target");
  }

  // Attachments must reference files the user owns (validated below, after the
  // message row exists so attachment rows can reference it).
  let attachmentFiles: Array<{
    id: string; mimeType: string; name: string; size: number;
    width: number | null; height: number | null; duration: number | null;
  }> = [];
  if (input.attachmentIds.length > 0) {
    const uniqueIds = [...new Set(input.attachmentIds)];
    const files = await prisma.fileAsset.findMany({
      where: { id: { in: uniqueIds }, ownerId: userId, deletedAt: null, scanStatus: { not: "FLAGGED" } },
      select: { id: true, mimeType: true, name: true, size: true, width: true, height: true, duration: true },
    });
    if (files.length !== uniqueIds.length) {
      throw new ApiError(400, "bad_request", "Invalid or unscanned attachment reference");
    }
    attachmentFiles = files;
  }

  // Global message ordering: seq is allocated inside a transaction with a
  // bounded retry so concurrent writers never collide on the unique seq.
  // A schedule time in the past publishes immediately.
  const scheduled = Boolean(input.scheduledFor && input.scheduledFor.getTime() > Date.now());
  // Rich structured message types must carry their matching definition and
  // cannot smuggle mismatched payloads across types.
  const isPollType = input.type === "POLL" || input.type === "QUIZ";
  if (isPollType && !input.poll) throw new ApiError(400, "bad_request", "Poll definition is required");
  if (input.type === "CHECKLIST" && !input.checklist) {
    throw new ApiError(400, "bad_request", "Checklist definition is required");
  }
  if (!isPollType && input.poll) throw new ApiError(400, "bad_request", "Poll definition only allowed for polls/quizzes");
  if (input.type !== "CHECKLIST" && input.checklist) {
    throw new ApiError(400, "bad_request", "Checklist definition only allowed for checklists");
  }
  if (input.poll?.quiz && input.type !== "QUIZ") {
    throw new ApiError(400, "bad_request", "Quiz polls must use type QUIZ");
  }
  if (input.poll && !input.poll.quiz && input.type === "QUIZ") {
    throw new ApiError(400, "bad_request", "QUIZ messages require quiz: true");
  }
  // Formatting is parsed server-side into plain text + safe entities (never
  // trusting client-supplied entity offsets).
  const rich = parseRichText(input.content);
  const poll = input.poll;
  const checklist = input.checklist;
  const message = await allocateSeqAndCreate((tx, seq) =>
    tx.message.create({
      data: {
        conversationId,
        senderId: userId,
        seq,
        type: input.type,
        content: rich.text,
        entitiesJson: jsonInput(rich.entities),
        payloadJson: input.payload ? jsonInput(input.payload) : undefined,
        replyToId: input.replyToId,
        scheduledFor: input.scheduledFor ?? null,
        publishedAt: scheduled ? null : new Date(),
        silent: input.silent ?? false,
        ...(poll
          ? {
              poll: {
                create: {
                  kind: poll.quiz ? "QUIZ" : "POLL",
                  question: poll.question,
                  anonymous: poll.anonymous,
                  allowMultiple: poll.allowMultiple,
                  options: {
                    create: poll.options.map((text, orderIdx) => ({
                      text,
                      orderIdx,
                      isCorrect: poll.quiz && poll.correctIndex === orderIdx,
                    })),
                  },
                },
              },
            }
          : {}),
        ...(checklist
          ? {
              checklist: {
                create: {
                  title: checklist.title,
                  items: {
                    create: checklist.items.map((text, orderIdx) => ({ text, orderIdx })),
                  },
                },
              },
            }
          : {}),
        ...(attachmentFiles.length > 0
          ? {
              attachments: {
                create: attachmentFiles.map((f) => ({
                  fileId: f.id,
                  kind: kindFromMime(f.mimeType),
                  name: f.name.slice(0, 255),
                  size: f.size,
                  mimeType: f.mimeType,
                  width: f.width,
                  height: f.height,
                  duration: f.duration,
                })),
              },
            }
          : {}),
      },
      include: messageInclude,
    })
  );

  if (!scheduled) {
    await prisma.conversation.update({
      where: { id: conversationId },
      data: { lastMessageAt: new Date() },
    });
    await prisma.conversationMember.updateMany({
      where: { conversationId, userId },
      data: { lastReadSeq: message.seq },
    });
  }

  const serialized = serializeMessage(message as unknown as DbMessage, { state: "sent", viewerId: userId });

  // Real-time fan-out to all member devices (sender's other tabs also receive it)
  const hub = getHub();
  if (hub && !scheduled) {
    await hub.publishToMembers(conversationId, {
      type: "message:new",
      message: serialized,
      conversationId,
    });
  }

  if (!scheduled) {
    await createNotifications(conversationId, message.id);
  }
  return serialized;
}

function isRetryableSeqError(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  return code === "P2002" || code === "P2034";
}

/**
 * Allocate the next global message sequence and create the row in a single
 * transaction. PostgreSQL transaction-scoped advisory locks serialize global
 * seq allocation across concurrent writers and instances; the lock releases on
 * commit/rollback and the unique-seq constraint remains a second safety net.
 */
async function allocateSeqAndCreate<T>(
  create: (tx: Prisma.TransactionClient, seq: number) => Promise<T>
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      return await prisma.$transaction(async (tx) => {
        // PostgreSQL transaction-scoped advisory lock serializes global seq
        // allocation across concurrent writers/instances; the lock releases on
        // commit/rollback. The unique constraint remains a second safety net.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(734213004, 101)`;
        const max = await tx.message.aggregate({ _max: { seq: true } });
        return create(tx, (max._max.seq ?? 0) + 1);
      });
    } catch (err) {
      if (!isRetryableSeqError(err) || attempt === 5) throw err;
      lastError = err;
      await new Promise((resolve) => setTimeout(resolve, 15 * (attempt + 1)));
    }
  }
  throw lastError;
}

const messageInclude = {
  sender: { select: { id: true, displayName: true, username: true, avatarFileId: true } },
  attachments: true,
  reactions: { select: { emoji: true, userId: true } },
  replyTo: { select: { id: true, content: true, sender: { select: { displayName: true } } } },
  poll: { include: { options: true, votes: true } },
  checklist: { include: { items: true } },
} as const;

function kindFromMime(mime: string): string {
  if (mime.startsWith("image/")) return "IMAGE";
  if (mime.startsWith("video/")) return "VIDEO";
  if (mime.startsWith("audio/")) return "AUDIO";
  return "DOCUMENT";
}

async function createNotifications(conversationId: string, messageId: string): Promise<void> {
  const msg = await prisma.message.findUnique({
    where: { id: messageId },
    select: {
      content: true,
      silent: true,
      senderId: true,
      sender: { select: { displayName: true } },
      conversation: { select: { id: true, title: true, type: true } },
    },
  });
  if (!msg || msg.silent) return;
  const conversation = msg.conversation;
  const members = await prisma.conversationMember.findMany({
    where: { conversationId, leftAt: null, muted: false, userId: { not: msg.senderId ?? undefined } },
    select: {
      userId: true,
      notifJson: true,
      user: { select: { notifJson: true } },
    },
  });
  const senderName = msg.sender?.displayName ?? "New message";
  const title =
    conversation.type === "PRIVATE"
      ? senderName
      : `${conversation.title ?? "Group"} \u2014 ${senderName}`;
  const rows: Array<{
    userId: string; type: string; title: string; body: string;
    dataJson: { conversationId: string; messageId: string };
  }> = [];
  const previewText = msg.content.replace(/\s+/g, " ").trim().slice(0, 120);
  for (const mem of members) {
    if (mem.notifJson && parseJsonObject(mem.notifJson).messages === false) continue;
    const userPrefs = parseJsonObject(mem.user?.notifJson);
    if (userPrefs.inAppMessages === false) continue;
    // Private-conversation previews are always generic; elsewhere users can
    // opt out of content previews in notifications.
    const allowPreview = conversation.type !== "PRIVATE" && userPrefs.previewMessages !== false;
    const body = allowPreview && previewText ? previewText.slice(0, 80) : "You have a new message";
    rows.push({
      userId: mem.userId,
      type: "MESSAGE",
      title,
      body,
      dataJson: { conversationId: conversation.id, messageId },
    });
  }
  if (rows.length > 0) {
    await prisma.notification.createMany({ data: rows });
    const hub = getHub();
    if (hub) {
      for (const row of rows) {
        hub.publishToUser(row.userId, { type: "notification", notification: { title: row.title, body: row.body, ...row.dataJson } });
      }
    }
  }
  // Web Push is delivered independently of in-app notification preference so
  // users can receive push while keeping the in-app feed quiet; the push
  // service enforces its own category/privacy/DND/sound preferences.
  const category = conversation.type === "GROUP" ? "group" : conversation.type === "CHANNEL" ? "channel" : "message";
  const pushJobs = members.map((mem) =>
    sendPushToUser(mem.userId, {
      title,
      body: previewText || "You have a new message",
      category,
      conversationId: conversation.id,
      messageId,
      privateConversation: conversation.type === "PRIVATE",
      allowPreview: true,
    }).catch((err) => {
      console.error(JSON.stringify({ level: "warn", msg: "push_delivery_failed", err: String((err as Error)?.message ?? err) }));
    })
  );
  await Promise.allSettled(pushJobs);
}

export async function editMessage(messageId: string, userId: string, content: string): Promise<SerializedMessage> {
  const msg = await prisma.message.findUnique({
    where: { id: messageId },
    include: { conversation: { select: { id: true, type: true } } },
  });
  if (!msg || msg.deletedAt) throw new ApiError(404, "not_found", "Message not found");
  const m = await requireMembership(msg.conversationId, userId);
  if (msg.scheduledFor && !msg.publishedAt && msg.senderId !== userId) {
    throw new ApiError(404, "not_found", "Message not found");
  }
  const perms = messagePermissions(m, userId, { senderId: msg.senderId });
  if (!perms.edit) throw new ApiError(403, "forbidden", "Only the sender can edit a message");

  const rich = parseRichText(content);
  const prev = await prisma.message.update({
    where: { id: messageId },
    data: { content: rich.text, entitiesJson: jsonInput(rich.entities), editedAt: new Date() },
    include: messageInclude,
  });
  await prisma.messageEdit.create({
    data: { messageId, editorId: userId, prevContent: msg.content, newContent: rich.text },
  });
  const serialized = serializeMessage(prev as unknown as DbMessage, { viewerId: userId });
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
  if (msg.scheduledFor && !msg.publishedAt && msg.senderId !== userId) {
    throw new ApiError(404, "not_found", "Message not found");
  }
  const perms = messagePermissions(m, userId, { senderId: msg.senderId });
  if (!perms.delete) throw new ApiError(403, "forbidden", "Not allowed to delete this message");

  // Delete-for-me semantics are not represented in the schema; refusing is
  // safer than silently deleting the message for every participant.
  if (!forAll) {
    throw new ApiError(400, "bad_request", "Delete-for-me is not supported; use forAll=true");
  }
  await prisma.message.update({
    where: { id: messageId },
    data: { deletedAt: new Date(), deletedForAll: true },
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
    select: { id: true, conversationId: true, deletedAt: true, senderId: true, scheduledFor: true, publishedAt: true },
  });
  if (!msg || msg.deletedAt) throw new ApiError(404, "not_found", "Message not found");
  await requireMembership(msg.conversationId, userId);
  if (msg.scheduledFor && !msg.publishedAt && msg.senderId !== userId) {
    throw new ApiError(404, "not_found", "Message not found");
  }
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
    select: { id: true, conversationId: true, senderId: true, deletedAt: true, scheduledFor: true, publishedAt: true },
  });
  if (!msg || msg.deletedAt) throw new ApiError(404, "not_found", "Message not found");
  const m = await requireMembership(msg.conversationId, userId);
  if (msg.scheduledFor && !msg.publishedAt && msg.senderId !== userId) {
    throw new ApiError(404, "not_found", "Message not found");
  }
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
  const uniqueTargets = [...new Set(targetConversationIds)];
  const uniqueSources = [...new Set(messageIds)];
  const sourceCache = new Map<string, Awaited<ReturnType<typeof loadForwardSource>>>();

  async function loadForwardSource(mid: string) {
    return prisma.message.findUnique({
      where: { id: mid },
      include: { attachments: true },
    });
  }

  let count = 0;
  for (const target of uniqueTargets) {
    const targetMembership = await requireMembership(target, userId);
    if (!canPost(targetMembership)) throw new ApiError(403, "forbidden", "Cannot post in target conversation");
    for (const mid of uniqueSources) {
      if (!sourceCache.has(mid)) sourceCache.set(mid, await loadForwardSource(mid));
      const src = sourceCache.get(mid);
      if (!src || src.deletedAt) continue;
      // Never forward an unpublished scheduled message.
      if (src.scheduledFor && !src.publishedAt) continue;
      // Authorization: sender can forward their own; others need membership of
      // the source conversation.
      if (src.senderId !== userId) {
        await requireMembership(src.conversationId, userId);
      }
      const now = new Date();
      const created = await allocateSeqAndCreate((tx, seq) =>
        tx.message.create({
          data: {
            conversationId: target,
            senderId: userId,
            seq,
            type: src.type,
            content: src.content,
            entitiesJson: src.entitiesJson as Prisma.InputJsonValue,
            payloadJson: src.payloadJson === null ? Prisma.DbNull : (src.payloadJson as Prisma.InputJsonValue),
            forwardFromId: src.id,
            publishedAt: now,
            ...(src.attachments.length > 0
              ? {
                  attachments: {
                    create: src.attachments.map((a) => ({
                      fileId: a.fileId,
                      kind: a.kind,
                      name: a.name,
                      size: a.size,
                      mimeType: a.mimeType,
                      width: a.width,
                      height: a.height,
                      duration: a.duration,
                    })),
                  },
                }
              : {}),
          },
          include: messageInclude,
        })
      );
      await prisma.conversation.update({
        where: { id: target },
        data: { lastMessageAt: now },
      });
      await prisma.conversationMember.updateMany({
        where: { conversationId: target, userId },
        data: { lastReadSeq: created.seq },
      });
      const serialized = serializeMessage(created as unknown as DbMessage, { state: "sent", viewerId: userId });
      const hub = getHub();
      hub?.publishToMembers(target, {
        type: "message:new",
        message: serialized,
        conversationId: target,
      });
      await createNotifications(target, created.id).catch((err) => {
        console.error(JSON.stringify({ level: "warn", msg: "forward_notification_failed", err: String((err as Error)?.message ?? err) }));
      });
      count++;
    }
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
    const now = new Date();
    // Claim publication atomically so concurrent ticks cannot double-publish.
    const claimed = await prisma.message.updateMany({
      where: { id: msg.id, publishedAt: null, deletedAt: null },
      data: { publishedAt: now },
    });
    if (claimed.count === 0) continue;
    await prisma.conversation.update({
      where: { id: msg.conversationId },
      data: { lastMessageAt: now },
    });
    const full = await prisma.message.findUnique({ where: { id: msg.id }, include: messageInclude });
    if (full) {
      const hub = getHub();
      const serialized = serializeMessage(full as unknown as DbMessage, { state: "sent", viewerId: full.senderId ?? undefined });
      hub?.publishToMembers(msg.conversationId, { type: "message:new", message: serialized, conversationId: msg.conversationId });
    }
    await createNotifications(msg.conversationId, msg.id).catch((err) => {
      console.error(JSON.stringify({ level: "warn", msg: "scheduled_notification_failed", err: String((err as Error)?.message ?? err) }));
    });
    count++;
  }
  return count;
}

// ---------------------------------------------------------------------------
// Polls, quizzes and collaborative checklists
// ---------------------------------------------------------------------------

async function loadStructuredMessage(messageId: string, userId: string): Promise<{ conversationId: string; message: SerializedMessage }> {
  const full = await prisma.message.findUnique({ where: { id: messageId }, include: messageInclude });
  if (!full || full.deletedAt) throw new ApiError(404, "not_found", "Message not found");
  if (full.scheduledFor && !full.publishedAt && full.senderId !== userId) {
    throw new ApiError(404, "not_found", "Message not found");
  }
  return {
    conversationId: full.conversationId,
    message: serializeMessage(full as unknown as DbMessage, { viewerId: userId }),
  };
}

export async function votePoll(messageId: string, optionId: string, userId: string): Promise<SerializedPoll> {
  const msg = await prisma.message.findUnique({
    where: { id: messageId },
    select: {
      id: true, conversationId: true, senderId: true, deletedAt: true, scheduledFor: true, publishedAt: true,
      poll: { select: { id: true, kind: true, closedAt: true, allowMultiple: true, options: { select: { id: true } } } },
    },
  });
  if (!msg || msg.deletedAt) throw new ApiError(404, "not_found", "Message not found");
  await requireMembership(msg.conversationId, userId);
  if (msg.scheduledFor && !msg.publishedAt && msg.senderId !== userId) {
    throw new ApiError(404, "not_found", "Message not found");
  }
  const poll = msg.poll;
  if (!poll) throw new ApiError(400, "bad_request", "Message is not a poll");
  if (poll.closedAt) throw new ApiError(409, "poll_closed", "This poll is closed");
  if (!poll.options.some((o) => o.id === optionId)) {
    throw new ApiError(400, "bad_request", "Option does not belong to this poll");
  }
  const isQuiz = poll.kind === "QUIZ";

  await prisma.$transaction(async (tx) => {
    if (isQuiz) {
      const existing = await tx.pollVote.findFirst({ where: { pollId: poll.id, userId } });
      if (existing) throw new ApiError(409, "already_voted", "You have already answered this quiz");
      await tx.pollVote.create({ data: { pollId: poll.id, optionId, userId } });
      return;
    }
    const existing = await tx.pollVote.findUnique({
      where: { pollId_optionId_userId: { pollId: poll.id, optionId, userId } },
    });
    if (existing) {
      // Toggling the same option removes the vote; single-choice polls switch
      // to the newly selected option.
      await tx.pollVote.delete({ where: { id: existing.id } });
      return;
    }
    if (!poll.allowMultiple) {
      await tx.pollVote.deleteMany({ where: { pollId: poll.id, userId } });
    }
    await tx.pollVote.create({ data: { pollId: poll.id, optionId, userId } });
  });

  const { conversationId, message } = await loadStructuredMessage(messageId, userId);
  const result = message.poll!;
  const hub = getHub();
  hub?.publishToMembers(conversationId, {
    type: "poll:updated",
    messageId,
    conversationId,
    poll: { ...result, myVotes: [] },
  });
  return result;
}

export async function closePoll(messageId: string, userId: string): Promise<SerializedPoll> {
  const msg = await prisma.message.findUnique({
    where: { id: messageId },
    select: { id: true, conversationId: true, senderId: true, deletedAt: true, poll: { select: { id: true, closedAt: true } } },
  });
  if (!msg || msg.deletedAt) throw new ApiError(404, "not_found", "Message not found");
  const member = await requireMembership(msg.conversationId, userId);
  if (!msg.poll) throw new ApiError(400, "bad_request", "Message is not a poll");
  const canClose = msg.senderId === userId || member.role === "OWNER" || member.role === "ADMIN";
  if (!canClose) throw new ApiError(403, "forbidden", "Only the author or an admin can close this poll");
  if (!msg.poll.closedAt) {
    await prisma.poll.update({ where: { id: msg.poll.id }, data: { closedAt: new Date() } });
  }
  const { conversationId, message } = await loadStructuredMessage(messageId, userId);
  const result = message.poll!;
  const hub = getHub();
  hub?.publishToMembers(conversationId, {
    type: "poll:updated",
    messageId,
    conversationId,
    poll: { ...result, myVotes: [] },
  });
  return result;
}

export async function toggleChecklistItem(
  messageId: string,
  itemId: string,
  userId: string,
  done?: boolean
): Promise<SerializedChecklist> {
  const msg = await prisma.message.findUnique({
    where: { id: messageId },
    select: {
      id: true, conversationId: true, senderId: true, deletedAt: true, scheduledFor: true, publishedAt: true,
      checklist: { select: { id: true, items: { select: { id: true, done: true } } } },
    },
  });
  if (!msg || msg.deletedAt) throw new ApiError(404, "not_found", "Message not found");
  await requireMembership(msg.conversationId, userId);
  if (msg.scheduledFor && !msg.publishedAt && msg.senderId !== userId) {
    throw new ApiError(404, "not_found", "Message not found");
  }
  const checklist = msg.checklist;
  if (!checklist) throw new ApiError(400, "bad_request", "Message is not a checklist");
  const item = checklist.items.find((i) => i.id === itemId);
  if (!item) throw new ApiError(404, "not_found", "Checklist item not found");
  const next = done ?? !item.done;
  await prisma.checklistItem.update({
    where: { id: itemId },
    data: { done: next, doneById: next ? userId : null, doneAt: next ? new Date() : null },
  });
  const { conversationId, message } = await loadStructuredMessage(messageId, userId);
  const result = message.checklist!;
  const hub = getHub();
  hub?.publishToMembers(conversationId, {
    type: "checklist:updated",
    messageId,
    conversationId,
    checklist: result,
  });
  return result;
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

export async function searchMessages(userId: string, q: string, opts: { conversationId?: string; senderId?: string; type?: string; from?: Date; to?: Date } = {}) {
  const trimmed = q.trim().slice(0, 200);
  if (!trimmed) return [];
  // PostgreSQL case-insensitive substring search (parameterized ILIKE).
  // The pg_trgm GIN indexes in 20261225000001_postgres_query_indexes back it.
  const memberships = await prisma.conversationMember.findMany({
    where: { userId, leftAt: null, conversation: { deletedAt: null } },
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
      content: { contains: trimmed, mode: "insensitive" },
      // Unpublished scheduled messages are only visible to their author.
      OR: [
        { scheduledFor: null },
        { publishedAt: { not: null } },
        { senderId: userId },
      ],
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

// ---------------------------------------------------------------------------
// Scheduled message management (author-scoped, server authoritative)
// ---------------------------------------------------------------------------

const scheduledInclude = {
  ...messageInclude,
  conversation: {
    select: {
      id: true,
      type: true,
      title: true,
      members: {
        where: { leftAt: null },
        select: { userId: true, user: { select: { id: true, displayName: true, username: true, avatarFileId: true } } },
      },
    },
  },
} as const;

export interface SerializedScheduledMessage extends SerializedMessage {
  conversation: {
    id: string;
    type: string;
    title: string | null;
    peer: { id: string; displayName: string; username: string; avatarFileId: string | null } | null;
  };
}

function serializeScheduled(
  row: Awaited<ReturnType<typeof prisma.message.findFirst>> & {
    conversation: {
      id: string; type: string; title: string | null;
      members: Array<{ userId: string; user: { id: string; displayName: string; username: string; avatarFileId: string | null } }>;
    };
  },
  viewerId: string
): SerializedScheduledMessage {
  const peerRow = row.conversation.type === "PRIVATE"
    ? row.conversation.members.find((m) => m.userId !== viewerId)?.user ?? null
    : null;
  const base = serializeMessage(row as unknown as DbMessage, { state: "sent", viewerId });
  return {
    ...base,
    conversation: {
      id: row.conversation.id,
      type: row.conversation.type,
      title: row.conversation.type === "PRIVATE" ? peerRow?.displayName ?? null : row.conversation.title,
      peer: peerRow,
    },
  };
}

export async function listScheduledMessages(userId: string): Promise<SerializedScheduledMessage[]> {
  const rows = await prisma.message.findMany({
    where: { senderId: userId, scheduledFor: { not: null }, publishedAt: null, deletedAt: null },
    orderBy: { scheduledFor: "asc" },
    take: 100,
    include: scheduledInclude,
  });
  return rows.map((row) => serializeScheduled(row as never, userId));
}

export const updateScheduledSchema = z
  .object({
    scheduledFor: z.coerce.date().optional(),
    content: z.string().max(20000).optional(),
    silent: z.boolean().optional(),
  })
  .refine((v) => v.scheduledFor !== undefined || v.content !== undefined || v.silent !== undefined, {
    message: "No changes provided",
  });

export async function updateScheduledMessage(
  messageId: string,
  userId: string,
  input: z.infer<typeof updateScheduledSchema>
): Promise<SerializedScheduledMessage> {
  const existing = await prisma.message.findFirst({
    where: {
      id: messageId,
      senderId: userId,
      scheduledFor: { not: null },
      publishedAt: null,
      deletedAt: null,
    },
    select: { id: true, type: true },
  });
  if (!existing) throw new ApiError(404, "not_found", "Scheduled message not found");
  const data: Prisma.MessageUpdateInput = {};
  if (input.scheduledFor !== undefined) {
    if (input.scheduledFor.getTime() <= Date.now() + 5_000) {
      throw new ApiError(400, "scheduled_in_past", "Schedule time must be at least a few seconds in the future");
    }
    data.scheduledFor = input.scheduledFor;
  }
  if (input.content !== undefined) {
    if (!["TEXT", "POLL", "QUIZ", "CHECKLIST"].includes(existing.type) && !input.content.trim()) {
      throw new ApiError(400, "bad_request", "Content is required");
    }
    const rich = parseRichText(input.content);
    data.content = rich.text;
    data.entitiesJson = jsonInput(rich.entities);
  }
  if (input.silent !== undefined) data.silent = input.silent;
  await prisma.message.update({ where: { id: messageId }, data });
  const full = await prisma.message.findUniqueOrThrow({ where: { id: messageId }, include: scheduledInclude });
  return serializeScheduled(full as never, userId);
}

export async function cancelScheduledMessage(messageId: string, userId: string): Promise<void> {
  const result = await prisma.message.updateMany({
    where: {
      id: messageId,
      senderId: userId,
      scheduledFor: { not: null },
      publishedAt: null,
      deletedAt: null,
    },
    data: { deletedAt: new Date() },
  });
  if (result.count === 0) throw new ApiError(404, "not_found", "Scheduled message not found");
}

export async function publishScheduledMessageNow(messageId: string, userId: string): Promise<SerializedMessage> {
  const now = new Date();
  const claimed = await prisma.message.updateMany({
    where: {
      id: messageId,
      senderId: userId,
      scheduledFor: { not: null },
      publishedAt: null,
      deletedAt: null,
    },
    data: { publishedAt: now, scheduledFor: null },
  });
  if (claimed.count === 0) throw new ApiError(404, "not_found", "Scheduled message not found");
  const full = await prisma.message.findUniqueOrThrow({ where: { id: messageId }, include: messageInclude });
  await prisma.conversation.update({ where: { id: full.conversationId }, data: { lastMessageAt: now } });
  await prisma.conversationMember.updateMany({
    where: { conversationId: full.conversationId, userId },
    data: { lastReadSeq: full.seq },
  });
  const serialized = serializeMessage(full as unknown as DbMessage, { state: "sent", viewerId: userId });
  const hub = getHub();
  if (hub) {
    await hub.publishToMembers(full.conversationId, {
      type: "message:new",
      message: serialized,
      conversationId: full.conversationId,
    });
  }
  await createNotifications(full.conversationId, full.id);
  return serialized;
}
