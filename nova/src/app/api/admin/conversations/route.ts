import { NextResponse } from "next/server";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { withApi } from "@/server/security/api";
import { prisma } from "@/server/db";
import {
  ADMIN_CONVERSATION_SELECT,
  attachConversationCreators,
  pageQuerySchema,
  parseQuery,
} from "@/server/admin/utils";

const listQuerySchema = pageQuerySchema.extend({
  q: z.string().trim().max(100).optional(),
  type: z.enum(["PRIVATE", "GROUP", "CHANNEL", "SAVED"]).optional(),
  status: z.enum(["all", "active", "deleted"]).default("all"),
});

/** GET /api/admin/conversations — paginated conversation directory. */
export const GET = withApi(
  async ({ req }) => {
    const q = parseQuery(listQuerySchema, req);
    const where: Prisma.ConversationWhereInput = {
      ...(q.q
        ? {
            OR: [
              { id: { contains: q.q, mode: "insensitive" } },
              { title: { contains: q.q, mode: "insensitive" } },
              { description: { contains: q.q, mode: "insensitive" } },
            ],
          }
        : {}),
      ...(q.type ? { type: q.type } : {}),
      ...(q.status === "active" ? { deletedAt: null } : {}),
      ...(q.status === "deleted" ? { deletedAt: { not: null } } : {}),
    };

    const [total, conversations] = await Promise.all([
      prisma.conversation.count({ where }),
      prisma.conversation.findMany({
        where,
        orderBy: [{ lastMessageAt: "desc" }, { createdAt: "desc" }],
        skip: (q.page - 1) * q.limit,
        take: q.limit,
        select: ADMIN_CONVERSATION_SELECT,
      }),
    ]);

    return NextResponse.json({
      conversations: await attachConversationCreators(conversations),
      total,
      page: q.page,
      limit: q.limit,
      pages: Math.max(1, Math.ceil(total / q.limit)),
    });
  },
  { admin: true, userRateLimit: "defaultApi" }
);
