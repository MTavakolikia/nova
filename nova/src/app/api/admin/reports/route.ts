import { NextResponse } from "next/server";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { withApi } from "@/server/security/api";
import { prisma } from "@/server/db";
import { pageQuerySchema, parseQuery } from "@/server/admin/utils";

const listQuerySchema = pageQuerySchema.extend({
  status: z.enum(["OPEN", "RESOLVED", "DISMISSED"]).optional(),
  targetType: z.enum(["USER", "MESSAGE", "CONVERSATION"]).optional(),
});

/** GET /api/admin/reports — moderation queue with target previews. */
export const GET = withApi(
  async ({ req }) => {
    const q = parseQuery(listQuerySchema, req);
    const where: Prisma.ReportWhereInput = {
      ...(q.status ? { status: q.status } : {}),
      ...(q.targetType ? { targetType: q.targetType } : {}),
    };

    const [total, reports] = await Promise.all([
      prisma.report.count({ where }),
      prisma.report.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (q.page - 1) * q.limit,
        take: q.limit,
        include: {
          reporter: { select: { id: true, username: true, displayName: true, email: true } },
        },
      }),
    ]);

    const userIds = new Set<string>();
    const messageIds = new Set<string>();
    const conversationIds = new Set<string>();
    const resolverIds = new Set<string>();
    for (const r of reports) {
      if (r.resolvedById) resolverIds.add(r.resolvedById);
      if (r.targetType === "USER") userIds.add(r.targetId);
      else if (r.targetType === "MESSAGE") messageIds.add(r.targetId);
      else if (r.targetType === "CONVERSATION") conversationIds.add(r.targetId);
    }

    const [users, messages, conversations, resolvers] = await Promise.all([
      userIds.size > 0
        ? prisma.user.findMany({
            where: { id: { in: [...userIds] } },
            select: {
              id: true, username: true, displayName: true, email: true,
              role: true, suspendedAt: true, deletedAt: true,
            },
          })
        : Promise.resolve([]),
      messageIds.size > 0
        ? prisma.message.findMany({
            where: { id: { in: [...messageIds] } },
            select: {
              id: true, conversationId: true, type: true, content: true,
              createdAt: true, deletedAt: true,
              sender: { select: { id: true, username: true, displayName: true } },
              conversation: { select: { id: true, title: true, type: true, deletedAt: true } },
            },
          })
        : Promise.resolve([]),
      conversationIds.size > 0
        ? prisma.conversation.findMany({
            where: { id: { in: [...conversationIds] } },
            select: {
              id: true, title: true, type: true, description: true,
              deletedAt: true, createdById: true, createdAt: true,
            },
          })
        : Promise.resolve([]),
      resolverIds.size > 0
        ? prisma.user.findMany({
            where: { id: { in: [...resolverIds] } },
            select: { id: true, username: true, displayName: true },
          })
        : Promise.resolve([]),
    ]);

    const userMap = new Map(users.map((u) => [u.id, u]));
    const messageMap = new Map(messages.map((m) => [m.id, m]));
    const conversationMap = new Map(conversations.map((c) => [c.id, c]));
    const resolverMap = new Map(resolvers.map((u) => [u.id, u]));

    return NextResponse.json({
      reports: reports.map((r) => {
        let target: Record<string, unknown> = { type: r.targetType, exists: false, id: r.targetId };
        if (r.targetType === "USER") {
          const u = userMap.get(r.targetId);
          if (u) target = { type: r.targetType, exists: true, ...u };
        } else if (r.targetType === "MESSAGE") {
          const m = messageMap.get(r.targetId);
          if (m) target = { exists: true, ...m };
        } else if (r.targetType === "CONVERSATION") {
          const c = conversationMap.get(r.targetId);
          if (c) target = { exists: true, ...c };
        }
        return {
          ...r,
          resolvedBy: r.resolvedById ? resolverMap.get(r.resolvedById) ?? null : null,
          target,
        };
      }),
      total,
      page: q.page,
      limit: q.limit,
      pages: Math.max(1, Math.ceil(total / q.limit)),
    });
  },
  { admin: true, userRateLimit: "defaultApi" }
);
