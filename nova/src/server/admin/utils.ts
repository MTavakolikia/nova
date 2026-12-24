import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/server/db";
import { ApiError } from "@/server/security/api";
import { getHub, type WsHub } from "@/server/realtime";

/**
 * Shared helpers for the super-admin console API.
 *
 * Admin routes are protected by `withApi(..., { admin: true })`, which verifies
 * both the session and the SUPER_ADMIN role on every request. These helpers
 * add the invariants that must hold across mutations: safe projections (never
 * passwords/2FA secrets), session/WS revocation and last-admin protection.
 */

export const ADMIN_USER_SELECT = {
  id: true,
  email: true,
  username: true,
  displayName: true,
  bio: true,
  statusText: true,
  avatarFileId: true,
  isBot: true,
  role: true,
  suspendedAt: true,
  suspendedReason: true,
  emailVerified: true,
  createdAt: true,
  updatedAt: true,
  deletedAt: true,
} satisfies Prisma.UserSelect;

export const ADMIN_CONVERSATION_SELECT = {
  id: true,
  type: true,
  title: true,
  description: true,
  avatarFileId: true,
  createdById: true,
  lastMessageAt: true,
  createdAt: true,
  updatedAt: true,
  deletedAt: true,
  _count: { select: { members: true, messages: true } },
} satisfies Prisma.ConversationSelect;

type AdminConversationRow = Prisma.ConversationGetPayload<{ select: typeof ADMIN_CONVERSATION_SELECT }>;

/** Attach creator summaries (Conversation.createdById has no Prisma relation). */
export async function attachConversationCreators<T extends { createdById: string | null }>(
  conversations: T[]
): Promise<Array<T & { createdBy: { id: string; username: string; displayName: string } | null }>> {
  const ids = [...new Set(conversations.map((c) => c.createdById).filter((v): v is string => Boolean(v)))];
  if (ids.length === 0) {
    return conversations.map((c) => ({ ...c, createdBy: null }));
  }
  const users = await prisma.user.findMany({
    where: { id: { in: ids } },
    select: { id: true, username: true, displayName: true },
  });
  const byId = new Map(users.map((u) => [u.id, u]));
  return conversations.map((c) => ({
    ...c,
    createdBy: c.createdById ? byId.get(c.createdById) ?? null : null,
  }));
}

export async function attachConversationCreator(
  conversation: AdminConversationRow
): Promise<AdminConversationRow & { createdBy: { id: string; username: string; displayName: string } | null }> {
  const [result] = await attachConversationCreators([conversation]);
  return result!;
}

export const pageQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export function parseQuery<T extends z.ZodTypeAny>(schema: T, req: Request): z.infer<T> {
  const url = new URL(req.url);
  const raw: Record<string, string> = {};
  for (const [key, value] of url.searchParams.entries()) raw[key] = value;
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new ApiError(400, "validation_error", "Invalid query parameters", parsed.error.issues);
  }
  return parsed.data as z.infer<T>;
}

export function pageResult<T>(items: T[], total: number, page: number, limit: number) {
  return {
    items,
    total,
    page,
    limit,
    pages: Math.max(1, Math.ceil(total / limit)),
  };
}

/** Revoke all (or all other) sessions and force-close matching WS sockets. */
export async function revokeUserAccess(userId: string, exceptSessionId?: string): Promise<number> {
  const res = await prisma.session.updateMany({
    where: {
      userId,
      revokedAt: null,
      ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}),
    },
    data: { revokedAt: new Date() },
  });
  const hub: WsHub | null = getHub();
  if (hub) {
    try {
      hub.closeUserSockets(userId, exceptSessionId);
    } catch {
      // Sockets may already be gone; DB revocation is authoritative.
    }
  }
  return res.count;
}

/** Ensure at least one other active SUPER_ADMIN remains after a destructive change. */
export async function assertAnotherActiveSuperAdmin(targetId: string): Promise<void> {
  const others = await prisma.user.count({
    where: {
      id: { not: targetId },
      role: "SUPER_ADMIN",
      deletedAt: null,
      suspendedAt: null,
    },
  });
  if (others < 1) {
    throw new ApiError(400, "last_super_admin", "At least one active super admin must remain");
  }
}

export function parseJsonObject(json: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(json || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function isUniqueViolation(err: unknown): boolean {
  return (err as { code?: string } | null)?.code === "P2002";
}

/** Map a unique-constraint failure to a non-leaking 409 for email/username conflicts. */
export async function conflictError(
  email: string | undefined,
  username: string | undefined,
  excludeUserId?: string
): Promise<ApiError | null> {
  if (email) {
    const existing = await prisma.user.findFirst({
      where: { email, ...(excludeUserId ? { id: { not: excludeUserId } } : {}) },
      select: { id: true },
    });
    if (existing) return new ApiError(409, "email_taken", "That email is already in use");
  }
  if (username) {
    const existing = await prisma.user.findFirst({
      where: { username, ...(excludeUserId ? { id: { not: excludeUserId } } : {}) },
      select: { id: true },
    });
    if (existing) return new ApiError(409, "username_taken", "That username is not available");
  }
  return null;
}
