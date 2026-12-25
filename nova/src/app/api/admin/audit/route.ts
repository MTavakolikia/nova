import { NextResponse } from "next/server";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { withApi } from "@/server/security/api";
import { prisma } from "@/server/db";
import { pageQuerySchema, parseJsonObject, parseQuery } from "@/server/admin/utils";

const listQuerySchema = pageQuerySchema.extend({
  q: z.string().trim().max(100).optional(),
  action: z.string().trim().max(64).optional(),
  userId: z.string().max(64).optional(),
});

/** GET /api/admin/audit — searchable security audit trail. */
export const GET = withApi(
  async ({ req }) => {
    const q = parseQuery(listQuerySchema, req);
    const search = q.q?.toLowerCase();
    const where: Prisma.AuditLogWhereInput = {
      ...(q.action ? { action: q.action } : {}),
      ...(q.userId ? { userId: q.userId } : {}),
      ...(search
        ? {
            OR: [
              { action: { contains: q.q!, mode: "insensitive" } },
              { targetId: { contains: q.q!, mode: "insensitive" } },
              { targetType: { contains: q.q!, mode: "insensitive" } },
              { ip: { contains: q.q!, mode: "insensitive" } },
              { user: { is: { OR: [
                { username: { contains: search, mode: "insensitive" } },
                { email: { contains: search, mode: "insensitive" } },
                { displayName: { contains: q.q!, mode: "insensitive" } },
              ] } } },
            ],
          }
        : {}),
    };

    const [total, logs] = await Promise.all([
      prisma.auditLog.count({ where }),
      prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (q.page - 1) * q.limit,
        take: q.limit,
        select: {
          id: true,
          userId: true,
          action: true,
          targetType: true,
          targetId: true,
          ip: true,
          userAgent: true,
          metaJson: true,
          createdAt: true,
          user: { select: { id: true, username: true, displayName: true, email: true } },
        },
      }),
    ]);

    return NextResponse.json({
      logs: logs.map(({ metaJson, ...rest }) => ({ ...rest, meta: parseJsonObject(metaJson) })),
      total,
      page: q.page,
      limit: q.limit,
      pages: Math.max(1, Math.ceil(total / q.limit)),
    });
  },
  { admin: true, userRateLimit: "defaultApi" }
);
