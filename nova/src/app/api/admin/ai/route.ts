import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/server/security/api";
import { prisma } from "@/server/db";
import { parseQuery } from "@/server/admin/utils";

const querySchema = z.object({
  days: z.coerce.number().int().min(1).max(90).default(30),
});

/** GET /api/admin/ai — platform-wide AI usage and tool execution stats. */
export const GET = withApi(
  async ({ req }) => {
    const { days } = parseQuery(querySchema, req);
    const since = new Date(Date.now() - days * 24 * 3600 * 1000);

    const [rows, byStatus, recentExecutions, conversations] = await Promise.all([
      prisma.aIUsage.findMany({
        where: { createdAt: { gte: since } },
        select: {
          provider: true, model: true, purpose: true,
          tokensIn: true, tokensOut: true, costEstimate: true, createdAt: true,
        },
      }),
      prisma.aIExecution.groupBy({
        by: ["status"],
        where: { createdAt: { gte: since } },
        _count: { _all: true },
      }),
      prisma.aIExecution.findMany({
        where: { createdAt: { gte: since } },
        orderBy: { createdAt: "desc" },
        take: 20,
        select: {
          id: true, userId: true, conversationId: true, toolName: true,
          status: true, durationMs: true, error: true, createdAt: true,
          user: { select: { id: true, username: true, displayName: true } },
        },
      }),
      prisma.aIConversation.count({ where: { createdAt: { gte: since }, deletedAt: null } }),
    ]);

    let tokensIn = 0;
    let tokensOut = 0;
    let costEstimate = 0;
    const byProvider = new Map<string, { provider: string; requests: number; tokensIn: number; tokensOut: number; costEstimate: number }>();
    const byModel = new Map<string, { provider: string; model: string; requests: number; tokensIn: number; tokensOut: number; costEstimate: number }>();
    const byPurpose = new Map<string, { purpose: string; requests: number; tokensIn: number; tokensOut: number; costEstimate: number }>();
    const daily = new Map<string, { date: string; requests: number; tokensIn: number; tokensOut: number; costEstimate: number }>();

    for (const row of rows) {
      tokensIn += row.tokensIn;
      tokensOut += row.tokensOut;
      costEstimate += row.costEstimate;

      const p = byProvider.get(row.provider) ?? { provider: row.provider, requests: 0, tokensIn: 0, tokensOut: 0, costEstimate: 0 };
      p.requests += 1; p.tokensIn += row.tokensIn; p.tokensOut += row.tokensOut; p.costEstimate += row.costEstimate;
      byProvider.set(row.provider, p);

      const modelKey = `${row.provider}\u0000${row.model}`;
      const m = byModel.get(modelKey) ?? { provider: row.provider, model: row.model, requests: 0, tokensIn: 0, tokensOut: 0, costEstimate: 0 };
      m.requests += 1; m.tokensIn += row.tokensIn; m.tokensOut += row.tokensOut; m.costEstimate += row.costEstimate;
      byModel.set(modelKey, m);

      const purpose = byPurpose.get(row.purpose) ?? { purpose: row.purpose, requests: 0, tokensIn: 0, tokensOut: 0, costEstimate: 0 };
      purpose.requests += 1; purpose.tokensIn += row.tokensIn; purpose.tokensOut += row.tokensOut; purpose.costEstimate += row.costEstimate;
      byPurpose.set(row.purpose, purpose);

      const date = row.createdAt.toISOString().slice(0, 10);
      const d = daily.get(date) ?? { date, requests: 0, tokensIn: 0, tokensOut: 0, costEstimate: 0 };
      d.requests += 1; d.tokensIn += row.tokensIn; d.tokensOut += row.tokensOut; d.costEstimate += row.costEstimate;
      daily.set(date, d);
    }

    const sortByTokens = <T extends { tokensIn: number; tokensOut: number }>(items: T[]) =>
      items.sort((a, b) => b.tokensIn + b.tokensOut - (a.tokensIn + a.tokensOut));

    return NextResponse.json({
      days,
      since: since.toISOString(),
      totals: {
        requests: rows.length,
        tokensIn,
        tokensOut,
        tokens: tokensIn + tokensOut,
        costEstimate,
      },
      byProvider: sortByTokens([...byProvider.values()]),
      byModel: sortByTokens([...byModel.values()]),
      byPurpose: sortByTokens([...byPurpose.values()]),
      daily: [...daily.values()].sort((a, b) => a.date.localeCompare(b.date)),
      executions: {
        byStatus: byStatus.map((s) => ({ status: s.status, count: s._count._all })),
        recent: recentExecutions,
      },
      conversations,
    });
  },
  { admin: true, userRateLimit: "defaultApi" }
);
