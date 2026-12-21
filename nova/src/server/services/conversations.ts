import { z } from "zod";
import { prisma } from "@/server/db";
import { ApiError } from "@/server/security/api";
import { audit } from "@/server/audit";
import { getHub } from "@/server/realtime";
import {
  isAdmin, isBlockedBetween, type Membership, type ConversationType,
} from "@/server/policies/conversations";

// ---------------------------------------------------------------------------
// Validation schemas
// ---------------------------------------------------------------------------

export const createConversationSchema = z.object({
  type: z.enum(["PRIVATE", "GROUP", "CHANNEL"]),
  /** PRIVATE: the other user's userId. GROUP/CHANNEL: title. */
  peerUserId: z.string().cuid().optional(),
  title: z.string().trim().min(1).max(100).optional(),
  description: z.string().trim().max(500).default(""),
  memberIds: z.array(z.string().cuid()).max(100).optional(),
}).refine(
  (v) => (v.type === "PRIVATE" ? Boolean(v.peerUserId) : Boolean(v.title)),
  { message: "PRIVATE requires peerUserId; GROUP/CHANNEL require title" }
);

export const updateConversationSchema = z.object({
  title: z.string().trim().min(1).max(100).optional(),
  description: z.string().trim().max(500).optional(),
  avatarFileId: z.string().cuid().optional(),
  slowModeSeconds: z.number().int().min(0).max(86400).optional(),
});

export const memberActionSchema = z.object({
  userId: z.string().cuid(),
  role: z.enum(["ADMIN", "MEMBER"]).optional(),
});

// ---------------------------------------------------------------------------
// Settings (JSON columns are zod-validated at the boundary)
// ---------------------------------------------------------------------------

export interface ConversationSettings {
  slowModeSeconds?: number;
  discussionOf?: string;
}

export function parseSettings(json: string): ConversationSettings {
  try {
    return z
      .object({ slowModeSeconds: z.number().int().min(0).max(86400).optional(), discussionOf: z.string().optional() })
      .parse(JSON.parse(json || "{}"));
  } catch {
    return {};
  }
}

// ---------------------------------------------------------------------------
// Conversation lifecycle
// ---------------------------------------------------------------------------

export async function ensureSavedConversation(userId: string): Promise<string> {
  const existing = await prisma.conversationMember.findFirst({
    where: { userId, conversation: { type: "SAVED", deletedAt: null } },
    select: { conversationId: true },
  });
  if (existing) return existing.conversationId;
  const conv = await prisma.conversation.create({
    data: { type: "SAVED", title: "Saved Messages", members: { create: { userId, role: "OWNER" } } },
  });
  return conv.id;
}

export async function createPrivateConversation(userId: string, peerUserId: string): Promise<string> {
  if (userId === peerUserId) {
    return ensureSavedConversation(userId);
  }
  const peer = await prisma.user.findFirst({
    where: { id: peerUserId, deletedAt: null },
    select: { id: true },
  });
  if (!peer) throw new ApiError(404, "not_found", "User not found");
  if (await isBlockedBetween(userId, peerUserId)) {
    throw new ApiError(403, "blocked", "Cannot start a conversation with this user");
  }
  // Reuse an existing private conversation between the two users.
  const mine = await prisma.conversationMember.findMany({
    where: { userId, leftAt: null, conversation: { type: "PRIVATE", deletedAt: null } },
    select: { conversationId: true },
  });
  if (mine.length > 0) {
    const shared = await prisma.conversationMember.findFirst({
      where: { userId: peerUserId, leftAt: null, conversationId: { in: mine.map((m) => m.conversationId) } },
      select: { conversationId: true },
    });
    if (shared) return shared.conversationId;
  }
  const conv = await prisma.conversation.create({
    data: {
      type: "PRIVATE",
      members: {
        create: [
          { userId, role: "MEMBER" },
          { userId: peerUserId, role: "MEMBER" },
        ],
      },
    },
  });
  await audit(userId, "CONVERSATION_CREATED", { targetType: "conversation", targetId: conv.id, meta: { type: "PRIVATE" } });
  return conv.id;
}

export async function createGroupOrChannel(
  userId: string,
  type: Extract<ConversationType, "GROUP" | "CHANNEL">,
  title: string,
  description: string,
  memberIds: string[]
): Promise<string> {
  const conv = await prisma.conversation.create({
    data: {
      type,
      title,
      description,
      createdById: userId,
      members: { create: { userId, role: type === "CHANNEL" ? "OWNER" : "OWNER" } },
    },
  });
  if (memberIds.length > 0) {
    // Only add users that exist and are not deleted; block nothing else here —
    // join links remain the primary growth path.
    const valid = await prisma.user.findMany({
      where: { id: { in: memberIds }, deletedAt: null },
      select: { id: true },
    });
    await prisma.conversationMember.createMany({
      data: valid
        .filter((u) => u.id !== userId)
        .map((u) => ({ conversationId: conv.id, userId: u.id, role: type === "CHANNEL" ? "SUBSCRIBER" : "MEMBER" })),
      
    });
  }
  await audit(userId, "CONVERSATION_CREATED", { targetType: "conversation", targetId: conv.id, meta: { type } });
  notifyNewConversation(conv.id, userId);
  return conv.id;
}

function notifyNewConversation(conversationId: string, actorId: string): void {
  const hub = getHub();
  if (!hub) return;
  hub.publishToConversation(conversationId, {
    type: "conversation:updated",
    conversationId,
    actorId,
  });
}

// ---------------------------------------------------------------------------
// Membership operations
// ---------------------------------------------------------------------------

export async function addMembers(m: Membership, memberIds: string[]): Promise<number> {
  const valid = await prisma.user.findMany({
    where: { id: { in: memberIds }, deletedAt: null },
    select: { id: true },
  });
  const role = m.conversation.type === "CHANNEL" ? "SUBSCRIBER" : "MEMBER";
  const res = await prisma.conversationMember.createMany({
    data: valid.map((u) => ({ conversationId: m.conversation.id, userId: u.id, role })),
    
  });
  notifyNewConversation(m.conversation.id, m.id);
  return res.count;
}

export async function removeMember(m: Membership, targetUserId: string, actorId: string): Promise<void> {
  const target = await prisma.conversationMember.findFirst({
    where: { conversationId: m.conversation.id, userId: targetUserId, leftAt: null },
  });
  if (!target) throw new ApiError(404, "not_found", "Member not found");
  if (target.role === "OWNER") throw new ApiError(403, "forbidden", "The owner cannot be removed");
  await prisma.conversationMember.update({ where: { id: target.id }, data: { leftAt: new Date() } });
  await audit(actorId, "MEMBER_REMOVED", {
    targetType: "conversation", targetId: m.conversation.id, meta: { removedUserId: targetUserId },
  });
}

export async function joinByInviteToken(token: string, userId: string): Promise<string> {
  const invite = await prisma.groupInvitation.findUnique({
    where: { token },
    include: { conversation: { select: { id: true, type: true, title: true, deletedAt: true } } },
  });
  if (!invite || invite.revokedAt || invite.conversation.deletedAt) {
    throw new ApiError(404, "not_found", "Invite not valid");
  }
  if (invite.expiresAt && invite.expiresAt < new Date()) {
    throw new ApiError(410, "invite_expired", "Invite link expired");
  }
  if (invite.maxUses !== null && invite.uses >= invite.maxUses) {
    throw new ApiError(410, "invite_exhausted", "Invite link usage limit reached");
  }
  const role = invite.conversation.type === "CHANNEL" ? "SUBSCRIBER" : "MEMBER";
  await prisma.conversationMember.upsert({
    where: { conversationId_userId: { conversationId: invite.conversationId, userId } },
    update: { leftAt: null },
    create: { conversationId: invite.conversationId, userId, role },
  });
  await prisma.groupInvitation.update({
    where: { id: invite.id },
    data: { uses: { increment: 1 } },
  });
  return invite.conversationId;
}

export async function changeRole(m: Membership, targetUserId: string, role: "ADMIN" | "MEMBER" | "SUBSCRIBER"): Promise<void> {
  const target = await prisma.conversationMember.findFirst({
    where: { conversationId: m.conversation.id, userId: targetUserId, leftAt: null },
  });
  if (!target) throw new ApiError(404, "not_found", "Member not found");
  if (target.role === "OWNER") throw new ApiError(403, "forbidden", "Cannot change the owner's role");
  await prisma.conversationMember.update({ where: { id: target.id }, data: { role } });
}

export async function leaveConversation(m: Membership, userId: string): Promise<void> {
  if (m.conversation.type === "SAVED") throw new ApiError(400, "bad_request", "Cannot leave Saved Messages");
  if (m.role === "OWNER" && m.conversation.type !== "PRIVATE") {
    // Transfer ownership to the most senior remaining admin/member, or delete
    // the conversation when empty.
    const others = await prisma.conversationMember.findMany({
      where: { conversationId: m.conversation.id, leftAt: null, userId: { not: userId } },
      orderBy: { joinedAt: "asc" },
      take: 1,
    });
    const next = others[0];
    if (!next) {
      await prisma.conversation.update({ where: { id: m.conversation.id }, data: { deletedAt: new Date() } });
    } else {
      await prisma.conversationMember.update({ where: { id: next.id }, data: { role: "OWNER" } });
    }
  }
  await prisma.conversationMember.updateMany({
    where: { conversationId: m.conversation.id, userId, leftAt: null },
    data: { leftAt: new Date() },
  });
}

export function assertAdmin(m: Membership): void {
  if (!isAdmin(m)) throw new ApiError(403, "forbidden", "Administrator permission required");
}
