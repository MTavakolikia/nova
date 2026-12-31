import { NextResponse } from "next/server";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { withApi, ApiError } from "@/server/security/api";
import { prisma } from "@/server/db";
import { hashPassword, passwordStrengthIssues } from "@/server/auth/password";
import { ensureSavedConversation } from "@/server/services/conversations";
import { audit } from "@/server/audit";
import {
  ADMIN_USER_SELECT,
  conflictError,
  isUniqueViolation,
  pageQuerySchema,
  parseQuery,
} from "@/server/admin/utils";

const listQuerySchema = pageQuerySchema.extend({
  q: z.string().trim().max(100).optional(),
  role: z.enum(["USER", "SUPER_ADMIN"]).optional(),
  status: z.enum(["all", "active", "suspended", "deleted"]).default("all"),
  sort: z.enum(["createdAt", "displayName", "username", "lastActiveAt"]).default("createdAt"),
  order: z.enum(["asc", "desc"]).default("desc"),
});

/** GET /api/admin/users — paginated user directory with search/filter. */
export const GET = withApi(
  async ({ req }) => {
    const q = parseQuery(listQuerySchema, req);
    const where: Prisma.UserWhereInput = {
      ...(q.q
        ? {
            OR: [
              { email: { contains: q.q, mode: "insensitive" } },
              { username: { contains: q.q, mode: "insensitive" } },
              { displayName: { contains: q.q, mode: "insensitive" } },
            ],
          }
        : {}),
      ...(q.role ? { role: q.role } : {}),
      ...(q.status === "active" ? { deletedAt: null, suspendedAt: null } : {}),
      ...(q.status === "suspended" ? { deletedAt: null, suspendedAt: { not: null } } : {}),
      ...(q.status === "deleted" ? { deletedAt: { not: null } } : {}),
    };

    // `lastActiveAt` lives on sessions, not User. Resolve the ordered id page
    // from sessions when requested, then load the full admin projections.
    let orderedIds: string[] | null = null;
    if (q.sort === "lastActiveAt") {
      const sessions = await prisma.session.groupBy({
        by: ["userId"],
        where: { userId: { in: (await prisma.user.findMany({ where, select: { id: true } })).map((u) => u.id) } },
        _max: { lastActiveAt: true },
      });
      const dir = q.order === "asc" ? 1 : -1;
      sessions.sort((a, b) => {
        const av = a._max.lastActiveAt?.getTime() ?? 0;
        const bv = b._max.lastActiveAt?.getTime() ?? 0;
        return (av - bv) * dir;
      });
      orderedIds = sessions.map((s) => s.userId);
    }
    const orderBy: Prisma.UserOrderByWithRelationInput =
      q.sort === "lastActiveAt" ? { createdAt: "desc" } : { [q.sort]: q.order };
    const [total, users] = await Promise.all([
      prisma.user.count({ where }),
      orderedIds
        ? prisma.user.findMany({
            where: { ...where, id: { in: orderedIds.slice((q.page - 1) * q.limit, q.page * q.limit) } },
            select: ADMIN_USER_SELECT,
          }).then((rows) => {
            const map = new Map(rows.map((r) => [r.id, r]));
            return orderedIds!
              .slice((q.page - 1) * q.limit, q.page * q.limit)
              .map((id) => map.get(id))
              .filter((r): r is (typeof rows)[number] => Boolean(r));
          })
        : prisma.user.findMany({
            where,
            orderBy,
            skip: (q.page - 1) * q.limit,
            take: q.limit,
            select: ADMIN_USER_SELECT,
          }),
    ]);

    const ids = users.map((u) => u.id);
    const sessionGroups =
      ids.length > 0
        ? await prisma.session.groupBy({
            by: ["userId"],
            where: { userId: { in: ids }, revokedAt: null, expiresAt: { gt: new Date() } },
            _count: { _all: true },
            _max: { lastActiveAt: true },
          })
        : [];
    const sessionsByUser = new Map(
      sessionGroups.map((g) => [g.userId, { count: g._count._all, lastActiveAt: g._max.lastActiveAt }])
    );

    return NextResponse.json({
      users: users.map((u) => ({
        ...u,
        activeSessions: sessionsByUser.get(u.id)?.count ?? 0,
        lastActiveAt: sessionsByUser.get(u.id)?.lastActiveAt ?? null,
      })),
      total,
      page: q.page,
      limit: q.limit,
      pages: Math.max(1, Math.ceil(total / q.limit)),
    });
  },
  { admin: true, userRateLimit: "defaultApi" }
);

const createSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  username: z
    .string()
    .trim()
    .min(3)
    .max(32)
    .regex(/^[a-zA-Z0-9_]+$/, "Username may only contain letters, digits and underscores")
    .transform((v) => v.toLowerCase()),
  displayName: z.string().trim().min(1).max(60),
  password: z.string().min(10).max(128),
  role: z.enum(["USER", "SUPER_ADMIN"]).default("USER"),
  emailVerified: z.boolean().default(true),
});

/** POST /api/admin/users — provision a local account. */
export const POST = withApi(
  async ({ body, req, ip, auth }) => {
    const input = body!;
    const issues = passwordStrengthIssues(input.password);
    if (issues.length > 0) {
      return NextResponse.json({ error: { code: "weak_password", message: issues.join("; ") } }, { status: 400 });
    }
    const conflict = await conflictError(input.email, input.username);
    if (conflict) throw conflict;

    const passwordHash = await hashPassword(input.password);
    let user;
    try {
      user = await prisma.user.create({
        data: {
          email: input.email,
          username: input.username,
          displayName: input.displayName,
          passwordHash,
          role: input.role,
          emailVerified: input.emailVerified ? new Date() : null,
        },
        select: ADMIN_USER_SELECT,
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        const raced = await conflictError(input.email, input.username);
        if (raced) throw raced;
        throw new ApiError(409, "conflict", "Email or username already in use");
      }
      throw err;
    }

    await ensureSavedConversation(user.id);
    await prisma.userAISettings.create({ data: { userId: user.id } }).catch(() => {});
    await audit(auth!.userId, "ADMIN_USER_CREATED", {
      targetType: "user",
      targetId: user.id,
      ip,
      userAgent: req.headers.get("user-agent") ?? undefined,
      meta: { role: user.role },
    });
    return NextResponse.json({ user }, { status: 201 });
  },
  { admin: true, userRateLimit: "defaultApi", body: createSchema }
);
