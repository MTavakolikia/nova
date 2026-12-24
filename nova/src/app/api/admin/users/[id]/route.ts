import { NextResponse } from "next/server";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { withApi, ApiError } from "@/server/security/api";
import { prisma } from "@/server/db";
import { hashPassword, passwordStrengthIssues } from "@/server/auth/password";
import { audit } from "@/server/audit";
import {
  ADMIN_USER_SELECT,
  assertAnotherActiveSuperAdmin,
  conflictError,
  isUniqueViolation,
  revokeUserAccess,
} from "@/server/admin/utils";

/** GET /api/admin/users/:id — profile, counts and recent sessions. */
export const GET = withApi(
  async ({ params }) => {
    const user = await prisma.user.findUnique({
      where: { id: params.id! },
      select: {
        ...ADMIN_USER_SELECT,
        _count: { select: { memberships: true, messages: true, reportsMade: true, auditLogs: true } },
      },
    });
    if (!user) throw new ApiError(404, "not_found", "User not found");

    const sessions = await prisma.session.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "desc" },
      take: 20,
      select: {
        id: true,
        deviceName: true,
        userAgent: true,
        ip: true,
        mfaSatisfied: true,
        createdAt: true,
        lastActiveAt: true,
        expiresAt: true,
        revokedAt: true,
      },
    });
    return NextResponse.json({ user, sessions });
  },
  { admin: true, userRateLimit: "defaultApi" }
);

const patchSchema = z
  .object({
    email: z.string().trim().toLowerCase().email().max(254).optional(),
    username: z
      .string()
      .trim()
      .min(3)
      .max(32)
      .regex(/^[a-zA-Z0-9_]+$/, "Username may only contain letters, digits and underscores")
      .transform((v) => v.toLowerCase())
      .optional(),
    displayName: z.string().trim().min(1).max(60).optional(),
    bio: z.string().max(300).optional(),
    statusText: z.string().max(120).optional(),
    role: z.enum(["USER", "SUPER_ADMIN"]).optional(),
    emailVerified: z.boolean().optional(),
    suspended: z.boolean().optional(),
    suspendedReason: z.string().trim().max(300).optional(),
    password: z.string().min(10).max(128).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "At least one field is required" });

/** PATCH /api/admin/users/:id — edit profile, role, suspension or password. */
export const PATCH = withApi(
  async ({ params, body, auth, ip, req }) => {
    const input = body!;
    const id = params.id!;
    const target = await prisma.user.findUnique({
      where: { id },
      select: {
        id: true, email: true, username: true, role: true,
        suspendedAt: true, suspendedReason: true, deletedAt: true,
      },
    });
    if (!target) throw new ApiError(404, "not_found", "User not found");
    if (target.deletedAt) throw new ApiError(400, "user_deleted", "Restore the user before editing");

    const isSelf = target.id === auth!.userId;
    if (isSelf && input.role !== undefined && input.role !== target.role) {
      throw new ApiError(400, "cannot_change_own_role", "You cannot change your own role");
    }
    if (isSelf && input.suspended === true) {
      throw new ApiError(400, "cannot_suspend_self", "You cannot suspend your own account");
    }
    const demotingAdmin = target.role === "SUPER_ADMIN" && input.role === "USER";
    const suspendingAdmin = target.role === "SUPER_ADMIN" && input.suspended === true;
    if (demotingAdmin || suspendingAdmin) {
      await assertAnotherActiveSuperAdmin(target.id);
    }

    if (input.password !== undefined) {
      const issues = passwordStrengthIssues(input.password);
      if (issues.length > 0) {
        throw new ApiError(400, "weak_password", issues.join("; "));
      }
    }
    const conflict = await conflictError(input.email, input.username, target.id);
    if (conflict) throw conflict;

    const data: Prisma.UserUpdateInput = {};
    if (input.email !== undefined && input.email !== target.email) data.email = input.email;
    if (input.username !== undefined && input.username !== target.username) data.username = input.username;
    if (input.displayName !== undefined) data.displayName = input.displayName;
    if (input.bio !== undefined) data.bio = input.bio;
    if (input.statusText !== undefined) data.statusText = input.statusText;
    if (input.role !== undefined) data.role = input.role;
    if (input.emailVerified !== undefined) data.emailVerified = input.emailVerified ? new Date() : null;

    let nowSuspended = false;
    let newlySuspended = false;
    if (input.suspended === true) {
      if (!target.suspendedAt) {
        data.suspendedAt = new Date();
        data.suspendedReason = input.suspendedReason || "Suspended by administrator";
        newlySuspended = true;
      } else if (input.suspendedReason !== undefined) {
        data.suspendedReason = input.suspendedReason;
      }
      nowSuspended = true;
    } else if (input.suspended === false && target.suspendedAt) {
      data.suspendedAt = null;
      data.suspendedReason = "";
    }

    const passwordChanged = input.password !== undefined;
    if (passwordChanged) data.passwordHash = await hashPassword(input.password!);

    try {
      await prisma.user.update({ where: { id: target.id }, data });
    } catch (err) {
      if (isUniqueViolation(err)) {
        const raced = await conflictError(input.email, input.username, target.id);
        if (raced) throw raced;
        throw new ApiError(409, "conflict", "Email or username already in use");
      }
      throw err;
    }

    let revokedSessions = 0;
    if (newlySuspended || (nowSuspended && passwordChanged)) {
      revokedSessions = await revokeUserAccess(target.id);
    } else if (passwordChanged) {
      revokedSessions = await revokeUserAccess(target.id, isSelf ? auth!.sessionId : undefined);
    }

    const changedFields = Object.keys(input).filter((k) => k !== "password");
    if (changedFields.length > 0) {
      await audit(auth!.userId, "ADMIN_USER_UPDATED", {
        targetType: "user",
        targetId: target.id,
        ip,
        userAgent: req.headers.get("user-agent") ?? undefined,
        meta: {
          fields: changedFields,
          ...(target.role !== (input.role ?? target.role)
            ? { role: { from: target.role, to: input.role } }
            : {}),
          ...(newlySuspended ? { suspended: true } : {}),
          ...(input.suspended === false && target.suspendedAt ? { unsuspended: true } : {}),
        },
      });
    }
    if (passwordChanged) {
      await audit(auth!.userId, "ADMIN_USER_PASSWORD_RESET", {
        targetType: "user",
        targetId: target.id,
        ip,
        userAgent: req.headers.get("user-agent") ?? undefined,
      });
    }

    const user = await prisma.user.findUniqueOrThrow({ where: { id: target.id }, select: ADMIN_USER_SELECT });
    return NextResponse.json({ user, revokedSessions });
  },
  { admin: true, userRateLimit: "defaultApi", body: patchSchema }
);

/** DELETE /api/admin/users/:id — soft-delete an account and revoke access. */
export const DELETE = withApi(
  async ({ params, auth, ip, req }) => {
    const id = params.id!;
    const target = await prisma.user.findUnique({
      where: { id },
      select: { id: true, role: true, deletedAt: true },
    });
    if (!target) throw new ApiError(404, "not_found", "User not found");
    if (target.id === auth!.userId) {
      throw new ApiError(400, "cannot_delete_self", "You cannot delete your own account");
    }
    if (target.deletedAt) return NextResponse.json({ ok: true });
    if (target.role === "SUPER_ADMIN") await assertAnotherActiveSuperAdmin(target.id);

    await prisma.user.update({ where: { id: target.id }, data: { deletedAt: new Date() } });
    await revokeUserAccess(target.id);
    await audit(auth!.userId, "ADMIN_USER_DELETED", {
      targetType: "user",
      targetId: target.id,
      ip,
      userAgent: req.headers.get("user-agent") ?? undefined,
    });
    return NextResponse.json({ ok: true });
  },
  { admin: true, userRateLimit: "defaultApi" }
);
