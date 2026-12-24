import { NextResponse } from "next/server";
import { withApi } from "@/server/security/api";
import { prisma } from "@/server/db";
import { getHub } from "@/server/realtime";

const DAY_MS = 24 * 3600 * 1000;

/** GET /api/admin/overview — platform totals, health and realtime stats. */
export const GET = withApi(
  async () => {
    const now = new Date();
    const last24h = new Date(now.getTime() - DAY_MS);
    const last7d = new Date(now.getTime() - 7 * DAY_MS);

    const [
      usersTotal,
      usersSuspended,
      usersDeleted,
      usersAdmins,
      usersNew7d,
      usersActive,
      conversationsTotal,
      conversationsDeleted,
      conversationsPrivate,
      conversationsGroups,
      conversationsChannels,
      conversationsSaved,
      messagesTotal,
      messagesDeleted,
      messages24h,
      messagesActive,
      reportsTotal,
      reportsOpen,
      reportsResolved,
      reportsDismissed,
      aiAgg,
      auditTotal,
      audit24h,
      filesAgg,
      filesTotal,
      activeSessions,
    ] = await Promise.all([
      prisma.user.count(),
      prisma.user.count({ where: { deletedAt: null, suspendedAt: { not: null } } }),
      prisma.user.count({ where: { deletedAt: { not: null } } }),
      prisma.user.count({ where: { role: "SUPER_ADMIN", deletedAt: null } }),
      prisma.user.count({ where: { createdAt: { gte: last7d }, deletedAt: null } }),
      prisma.user.count({ where: { deletedAt: null, suspendedAt: null } }),
      prisma.conversation.count(),
      prisma.conversation.count({ where: { deletedAt: { not: null } } }),
      prisma.conversation.count({ where: { type: "PRIVATE", deletedAt: null } }),
      prisma.conversation.count({ where: { type: "GROUP", deletedAt: null } }),
      prisma.conversation.count({ where: { type: "CHANNEL", deletedAt: null } }),
      prisma.conversation.count({ where: { type: "SAVED", deletedAt: null } }),
      prisma.message.count(),
      prisma.message.count({ where: { deletedAt: { not: null } } }),
      prisma.message.count({ where: { createdAt: { gte: last24h } } }),
      prisma.message.count({ where: { deletedAt: null } }),
      prisma.report.count(),
      prisma.report.count({ where: { status: "OPEN" } }),
      prisma.report.count({ where: { status: "RESOLVED" } }),
      prisma.report.count({ where: { status: "DISMISSED" } }),
      prisma.aIUsage.aggregate({
        _sum: { tokensIn: true, tokensOut: true, costEstimate: true },
        _count: { _all: true },
      }),
      prisma.auditLog.count(),
      prisma.auditLog.count({ where: { createdAt: { gte: last24h } } }),
      prisma.fileAsset.aggregate({ where: { deletedAt: null }, _sum: { size: true }, _count: { _all: true } }),
      prisma.fileAsset.count({ where: { deletedAt: null } }),
      prisma.session.count({ where: { revokedAt: null, expiresAt: { gt: now } } }),
    ]);

    const aiTokensIn = aiAgg._sum.tokensIn ?? 0;
    const aiTokensOut = aiAgg._sum.tokensOut ?? 0;
    const hub = getHub();

    return NextResponse.json({
      generatedAt: now.toISOString(),
      users: {
        total: usersTotal,
        active: usersActive,
        suspended: usersSuspended,
        deleted: usersDeleted,
        admins: usersAdmins,
        new7d: usersNew7d,
      },
      conversations: {
        total: conversationsTotal,
        active: conversationsTotal - conversationsDeleted,
        deleted: conversationsDeleted,
        private: conversationsPrivate,
        groups: conversationsGroups,
        channels: conversationsChannels,
        saved: conversationsSaved,
      },
      messages: {
        total: messagesTotal,
        active: messagesActive,
        deleted: messagesDeleted,
        last24h: messages24h,
      },
      reports: {
        total: reportsTotal,
        open: reportsOpen,
        resolved: reportsResolved,
        dismissed: reportsDismissed,
      },
      ai: {
        requests: aiAgg._count._all,
        tokensIn: aiTokensIn,
        tokensOut: aiTokensOut,
        tokens: aiTokensIn + aiTokensOut,
        costEstimate: aiAgg._sum.costEstimate ?? 0,
      },
      audit: { total: auditTotal, last24h: audit24h },
      files: { total: filesTotal, bytes: filesAgg._sum.size ?? 0 },
      sessions: { active: activeSessions },
      realtime: hub ? hub.stats() : null,
      system: {
        version: "1.0.0",
        node: process.version,
        uptimeSec: Math.floor(process.uptime()),
      },
    });
  },
  { admin: true, userRateLimit: "defaultApi" }
);
