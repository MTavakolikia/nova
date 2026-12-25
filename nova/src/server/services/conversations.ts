import { z } from "zod";
import { prisma } from "@/server/db";
import { parseJsonObject } from "@/server/json";
import { ApiError } from "@/server/security/api";
import { audit } from "@/server/audit";
import { getHub } from "@/server/realtime";
import {
  isAdmin, canManageMembers, isBlockedBetween, type Membership, type ConversationType,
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

export function parseSettings(value: unknown): ConversationSettings {
  try {
    return z
      .object({ slowModeSeconds: z.number().int().min(0).max(86400).optional(), discussionOf: z.string().optional() })
      .parse(parseJsonObject(value));
  } catch {
    return {};
  }
}

// ---------------------------------------------------------------------------
// Conversation lifecycle
// ---------------------------------------------------------------------------

export async function ensureSavedConversation(userId: string): Promise<string> {
  const findExisting = () =>
    prisma.conversationMember.findFirst({
      where: { userId, conversation: { type: "SAVED", deletedAt: null } },
      select: { conversationId: true },
    });
  const existing = await findExisting();
  if (existing) return existing.conversationId;
  try {
    return await prisma.$transaction(async (tx) => {
      const inside = await tx.conversationMember.findFirst({
        where: { userId, conversation: { type: "SAVED", deletedAt: null } },
        select: { conversationId: true },
      });
      if (inside) return inside.conversationId;
      const conv = await tx.conversation.create({
        data: { type: "SAVED", title: "Saved Messages", members: { create: { userId, role: "OWNER" } } },
        select: { id: true },
      });
      return conv.id;
    });
  } catch {
    // Concurrent first-use race: another request created the saved chat.
    const again = await findExisting();
    if (again) return again.conversationId;
    throw new ApiError(500, "internal_error", "Could not create Saved Messages");
  }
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
    // Only add users that exist and are not deleted; dedupe to avoid unique
    // constraint collisions from repeated ids in the same request.
    const uniqueIds = [...new Set(memberIds)].filter((id) => id !== userId);
    const valid = await prisma.user.findMany({
      where: { id: { in: uniqueIds }, deletedAt: null },
      select: { id: true },
    });
    if (valid.length > 0) {
      await prisma.conversationMember.createMany({
        data: valid.map((u) => ({
          conversationId: conv.id,
          userId: u.id,
          role: type === "CHANNEL" ? "SUBSCRIBER" : "MEMBER",
        })),
      });
    }
  }
  await audit(userId, "CONVERSATION_CREATED", { targetType: "conversation", targetId: conv.id, meta: { type } });
  notifyNewConversation(conv.id, userId);
  return conv.id;
}

function notifyNewConversation(conversationId: string, actorId: string): void {
  const hub = getHub();
  if (!hub) return;
  void hub
    .publishToMembers(conversationId, {
      type: "conversation:updated",
      conversationId,
      actorId,
    })
    .catch(() => {});
}

// ---------------------------------------------------------------------------
// Membership operations
// ---------------------------------------------------------------------------

export async function addMembers(m: Membership, memberIds: string[]): Promise<number> {
  if (!canManageMembers(m)) {
    throw new ApiError(403, "forbidden", "Administrator permission required");
  }
  const uniqueIds = [...new Set(memberIds)];
  const valid = uniqueIds.length > 0
    ? await prisma.user.findMany({
        where: { id: { in: uniqueIds }, deletedAt: null },
        select: { id: true },
      })
    : [];
  const role = m.conversation.type === "CHANNEL" ? "SUBSCRIBER" : "MEMBER";
  const existing = await prisma.conversationMember.findMany({
    where: { conversationId: m.conversation.id, userId: { in: valid.map((u) => u.id) } },
    select: { userId: true, leftAt: true },
  });
  const existingMap = new Map(existing.map((e) => [e.userId, e]));
  let added = 0;
  for (const u of valid) {
    const prior = existingMap.get(u.id);
    if (prior && prior.leftAt === null) continue;
    await prisma.conversationMember.upsert({
      where: { conversationId_userId: { conversationId: m.conversation.id, userId: u.id } },
      // A returning member starts at the base role again (never regains admin).
      update: { leftAt: null, role },
      create: { conversationId: m.conversation.id, userId: u.id, role },
    });
    added++;
  }
  if (added > 0) notifyNewConversation(m.conversation.id, m.id);
  return added;
}

export async function removeMember(m: Membership, targetUserId: string, _actorId: string): Promise<void> {
  if (!canManageMembers(m)) {
    throw new ApiError(403, "forbidden", "Administrator permission required");
  }
  const target = await prisma.conversationMember.findFirst({
    where: { conversationId: m.conversation.id, userId: targetUserId, leftAt: null },
  });
  if (!target) throw new ApiError(404, "not_found", "Member not found");
  if (target.role === "OWNER") throw new ApiError(403, "forbidden", "The owner cannot be removed");
  // Admins may not remove other admins — owner only.
  if (target.role === "ADMIN" && m.role !== "OWNER") {
    throw new ApiError(403, "forbidden", "Only the owner can remove administrators");
  }
  await prisma.conversationMember.update({ where: { id: target.id }, data: { leftAt: new Date() } });
}

export async function joinByInviteToken(token: string, userId: string): Promise<string> {
  const invite = await prisma.groupInvitation.findUnique({
    where: { token },
    include: { conversation: { select: { id: true, type: true, title: true, deletedAt: true } } },
  });
  if (!invite || invite.revokedAt || invite.conversation.deletedAt) {
    throw new ApiError(404, "not_found", "Invite not valid");
  }
  const existing = await prisma.conversationMember.findUnique({
    where: { conversationId_userId: { conversationId: invite.conversationId, userId } },
    select: { leftAt: true },
  });
  if (existing && existing.leftAt === null) return invite.conversationId;
  if (invite.expiresAt && invite.expiresAt < new Date()) {
    throw new ApiError(410, "invite_expired", "Invite link expired");
  }
  if (invite.maxUses !== null && invite.uses >= invite.maxUses) {
    throw new ApiError(410, "invite_exhausted", "Invite link usage limit reached");
  }
  const role = invite.conversation.type === "CHANNEL" ? "SUBSCRIBER" : "MEMBER";
  const now = new Date();
  // Atomically claim one use while re-validating revocation/expiry/limits so
  // concurrent joins cannot exceed maxUses or redeem after revocation.
  const claimed = await prisma.groupInvitation.updateMany({
    where: {
      id: invite.id,
      revokedAt: null,
      ...(invite.expiresAt ? { expiresAt: { gt: now } } : {}),
      ...(invite.maxUses !== null ? { uses: { lt: invite.maxUses } } : {}),
    },
    data: { uses: { increment: 1 } },
  });
  if (claimed.count === 0) {
    throw new ApiError(410, "invite_exhausted", "Invite link is no longer valid");
  }
  await prisma.conversationMember.upsert({
    where: { conversationId_userId: { conversationId: invite.conversationId, userId } },
    update: { leftAt: null, role },
    create: { conversationId: invite.conversationId, userId, role },
  });
  return invite.conversationId;
}

export async function changeRole(m: Membership, targetUserId: string, role: "ADMIN" | "MEMBER" | "SUBSCRIBER"): Promise<void> {
  if (!canManageMembers(m)) {
    throw new ApiError(403, "forbidden", "Administrator permission required");
  }
  // Roles are conversation-type specific: channels have subscribers, groups
  // have members.
  if (m.conversation.type === "CHANNEL" && role === "MEMBER") {
    throw new ApiError(400, "bad_request", "Channels use SUBSCRIBER or ADMIN roles");
  }
  if (m.conversation.type === "GROUP" && role === "SUBSCRIBER") {
    throw new ApiError(400, "bad_request", "Groups use MEMBER or ADMIN roles");
  }
  const target = await prisma.conversationMember.findFirst({
    where: { conversationId: m.conversation.id, userId: targetUserId, leftAt: null },
  });
  if (!target) throw new ApiError(404, "not_found", "Member not found");
  if (target.role === "OWNER") throw new ApiError(403, "forbidden", "Cannot change the owner's role");
  // Only the owner may grant ADMIN or modify an existing admin's role.
  if (m.role !== "OWNER" && (role === "ADMIN" || target.role === "ADMIN")) {
    throw new ApiError(403, "forbidden", "Only the owner can manage administrators");
  }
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
