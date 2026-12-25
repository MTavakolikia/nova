import { NextResponse } from "next/server";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { withApi } from "@/server/security/api";
import { prisma } from "@/server/db";
import { pageQuerySchema, parseQuery } from "@/server/admin/utils";

const listQuerySchema = pageQuerySchema.extend({
  q: z.string().trim().max(200).optional(),
  conversationId: z.string().max(64).optional(),
  senderId: z.string().max(64).optional(),
  status: z.enum(["all", "active", "deleted"]).default("all"),
});

/** GET /api/admin/messages — search and inspect messages across all chats. */
export const GET = withApi(
  async ({ req }) => {
    const q = parseQuery(listQuerySchema, req);
    const where: Prisma.MessageWhereInput = {
      ...(q.conversationId ? { conversationId: q.conversationId } : {}),
      ...(q.senderId ? { senderId: q.senderId } : {}),
      ...(q.status === "active" ? { deletedAt: null } : {}),
      ...(q.status === "deleted" ? { deletedAt: { not: null } } : {}),
      ...(q.q
        ? {
            OR: [
              { content: { contains: q.q, mode: "insensitive" } },
              { id: { contains: q.q, mode: "insensitive" } },
              { sender: { username: { contains: q.q, mode: "insensitive" } } },
              { sender: { displayName: { contains: q.q, mode: "insensitive" } } },
            ],
          }
        : {}),
    };

    const [total, messages] = await Promise.all([
      prisma.message.count({ where }),
      prisma.message.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (q.page - 1) * q.limit,
        take: q.limit,
        select: {
          id: true,
          conversationId: true,
          senderId: true,
          seq: true,
          type: true,
          content: true,
          pinnedAt: true,
          scheduledFor: true,
          createdAt: true,
          editedAt: true,
          deletedAt: true,
          deletedForAll: true,
          sender: { select: { id: true, username: true, displayName: true } },
          conversation: { select: { id: true, title: true, type: true, deletedAt: true } },
        },
      }),
    ]);

    return NextResponse.json({
      messages,
      total,
      page: q.page,
      limit: q.limit,
      pages: Math.max(1, Math.ceil(total / q.limit)),
    });
  },
  { admin: true, userRateLimit: "defaultApi" }
);
