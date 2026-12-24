import { prisma } from "@/server/db";
import { ApiError } from "@/server/security/api";

/**
 * Authorization policies — the single source of truth for access control.
 *
 * Every protected operation goes through these helpers; API routes and the
 * WebSocket layer MUST NOT query membership tables directly for decisions.
 * All authorization is derived from the server-verified session — user IDs
 * supplied by the client are never trusted.
 */

export type ConversationType = "PRIVATE" | "GROUP" | "CHANNEL" | "SAVED";
export type MemberRole = "OWNER" | "ADMIN" | "MEMBER" | "SUBSCRIBER";

export interface Membership {
  id: string;
  role: MemberRole;
  muted: boolean;
  archived: boolean;
  pinned: boolean;
  folderId: string | null;
  lastReadSeq: number;
  conversation: {
    id: string;
    type: ConversationType;
    title: string | null;
    description: string;
    avatarFileId: string | null;
    createdById: string | null;
    settingsJson: string;
    lastMessageAt: Date | null;
  };
}

/** Fetch the caller's membership or throw 404 (never 403 — avoids existence leaks). */
export async function requireMembership(conversationId: string, userId: string): Promise<Membership> {
  const member = await prisma.conversationMember.findFirst({
    where: { conversationId, userId, leftAt: null, conversation: { deletedAt: null } },
    include: {
      conversation: {
        select: {
          id: true, type: true, title: true, description: true,
          avatarFileId: true, createdById: true, settingsJson: true,
          lastMessageAt: true,
        },
      },
    },
  });
  if (!member) throw new ApiError(404, "not_found", "Conversation not found");
  return member as unknown as Membership;
}

export function isAdmin(m: Membership): boolean {
  return m.role === "OWNER" || m.role === "ADMIN";
}

export function canPost(m: Membership): boolean {
  if (m.conversation.type === "CHANNEL") return isAdmin(m);
  return true;
}

export function canManageMembers(m: Membership): boolean {
  return m.conversation.type !== "PRIVATE" && m.conversation.type !== "SAVED" && isAdmin(m);
}

export function canEditConversation(m: Membership): boolean {
  return m.conversation.type !== "PRIVATE" && m.conversation.type !== "SAVED" && isAdmin(m);
}

/**
 * Message-level permissions.
 *  - edit:   sender only (and only in non-channel types; channels via admin broadcast)
 *  - delete: sender always; admins for moderation
 *  - pin:    admins in groups/channels; anyone in private/saved
 */
export function messagePermissions(
  m: Membership,
  userId: string,
  message: { senderId: string | null }
): { edit: boolean; delete: boolean; pin: boolean } {
  const isSender = message.senderId === userId;
  return {
    edit: isSender,
    delete: isSender || isAdmin(m),
    pin: m.conversation.type === "GROUP" || m.conversation.type === "CHANNEL" ? isAdmin(m) : true,
  };
}

/** Slow mode enforcement for groups/channels. Returns ms remaining, 0 if allowed. */
export function slowModeRemainingMs(
  m: Membership,
  settings: { slowModeSeconds?: number },
  lastSenderMessageAt: Date | null
): number {
  const seconds = settings.slowModeSeconds ?? 0;
  if (seconds <= 0 || isAdmin(m)) return 0;
  if (!lastSenderMessageAt) return 0;
  const remaining = seconds * 1000 - (Date.now() - lastSenderMessageAt.getTime());
  return Math.max(0, remaining);
}

/** Blocked-user relationship check used before creating private conversations. */
export async function isBlockedBetween(userA: string, userB: string): Promise<boolean> {
  const block = await prisma.blockedUser.findFirst({
    where: {
      OR: [
        { blockerId: userA, blockedId: userB },
        { blockerId: userB, blockedId: userA },
      ],
    },
  });
  return block !== null;
}

/** File access authorization: file must be the caller's own upload, a visible
 *  user avatar allowed by that user's profile-photo privacy setting, a
 *  conversation avatar for a conversation the caller belongs to, or an
 *  attachment in a conversation the caller is a member of. */
export async function canAccessFile(fileId: string, userId: string): Promise<boolean> {
  const file = await prisma.fileAsset.findFirst({
    where: { id: fileId, deletedAt: null },
    select: { id: true, ownerId: true },
  });
  if (!file) return false;
  if (file.ownerId === userId) return true;

  // User avatar: respect the owner's profilePhoto privacy setting.
  const avatarOwner = await prisma.user.findFirst({
    where: { avatarFileId: fileId, deletedAt: null },
    select: { id: true, privacyJson: true },
  });
  if (avatarOwner) {
    let photoSetting: unknown = "everyone";
    try {
      photoSetting = (JSON.parse(avatarOwner.privacyJson || "{}") as { profilePhoto?: unknown }).profilePhoto ?? "everyone";
    } catch {
      photoSetting = "everyone";
    }
    if (photoSetting === "everyone") return true;
    if (photoSetting === "contacts") {
      const reverseContact = await prisma.contact.findFirst({
        where: { ownerId: avatarOwner.id, contactId: userId },
        select: { id: true },
      });
      return reverseContact !== null;
    }
    return false;
  }

  // Conversation avatar: any active member may view it.
  const conversationAvatar = await prisma.conversation.findFirst({
    where: { avatarFileId: fileId, deletedAt: null },
    select: { id: true },
  });
  if (conversationAvatar) {
    const member = await prisma.conversationMember.findFirst({
      where: { conversationId: conversationAvatar.id, userId, leftAt: null },
      select: { id: true },
    });
    return member !== null;
  }

  // Message attachment: visible message in a conversation the caller belongs to.
  const attachment = await prisma.messageAttachment.findFirst({
    where: {
      fileId,
      message: {
        deletedAt: null,
        OR: [
          { scheduledFor: null },
          { publishedAt: { not: null } },
          { senderId: userId },
        ],
      },
    },
    select: { message: { select: { conversationId: true } } },
  });
  if (!attachment) return false;
  const member = await prisma.conversationMember.findFirst({
    where: { conversationId: attachment.message.conversationId, userId, leftAt: null },
    select: { id: true },
  });
  return member !== null;
}
