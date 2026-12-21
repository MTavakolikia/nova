import { prisma } from "@/server/db";
import { ApiError } from "@/server/security/api";

/**
 * AI usage tracking and quota enforcement.
 *
 * Usage rows are written per request (provider, model, token counts, cost
 * estimate). Quotas are enforced against rolling daily usage derived from
 * AIUsage rows. Cost estimation uses public per-model list prices (documented
 * in docs/architecture/ai.md); the built-in managed provider is priced at 0
 * for the user.
 */

const COST_PER_1K_TOKENS: Record<string, { in: number; out: number }> = {
  openai: { in: 0.00015, out: 0.0006 },
  openrouter: { in: 0.0002, out: 0.0008 },
  anthropic: { in: 0.003, out: 0.015 },
  gemini: { in: 0.0001, out: 0.0004 },
  zai: { in: 0, out: 0 },
};

export function estimateCost(provider: string, tokensIn: number, tokensOut: number): number {
  const price = COST_PER_1K_TOKENS[provider] ?? { in: 0, out: 0 };
  return (tokensIn / 1000) * price.in + (tokensOut / 1000) * price.out;
}

export async function recordUsage(input: {
  userId: string;
  provider: string;
  model: string;
  purpose?: string;
  tokensIn: number;
  tokensOut: number;
}): Promise<void> {
  await prisma.aIUsage.create({
    data: {
      userId: input.userId,
      provider: input.provider,
      model: input.model,
      purpose: input.purpose ?? "chat",
      tokensIn: input.tokensIn,
      tokensOut: input.tokensOut,
      costEstimate: estimateCost(input.provider, input.tokensIn, input.tokensOut),
    },
  });
}

export interface UsageSummary {
  tokensToday: number;
  tokensThisMonth: number;
  dailyLimit: number;
  costEstimateMonth: number;
}

export async function usageSummary(userId: string): Promise<UsageSummary> {
  const settings = await prisma.userAISettings.upsert({
    where: { userId },
    update: {},
    create: { userId },
  });
  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);
  const monthStart = new Date();
  monthStart.setDate(1);
  monthStart.setHours(0, 0, 0, 0);

  const [day, month] = await Promise.all([
    prisma.aIUsage.aggregate({
      where: { userId, createdAt: { gte: dayStart } },
      _sum: { tokensIn: true, tokensOut: true, costEstimate: true },
    }),
    prisma.aIUsage.aggregate({
      where: { userId, createdAt: { gte: monthStart } },
      _sum: { tokensIn: true, tokensOut: true, costEstimate: true },
    }),
  ]);

  return {
    tokensToday: (day._sum.tokensIn ?? 0) + (day._sum.tokensOut ?? 0),
    tokensThisMonth: (month._sum.tokensIn ?? 0) + (month._sum.tokensOut ?? 0),
    dailyLimit: settings.dailyTokenLimit,
    costEstimateMonth: month._sum.costEstimate ?? 0,
  };
}

/** Throws 429 when the user has exhausted their daily token quota. */
export async function enforceDailyQuota(userId: string): Promise<void> {
  const summary = await usageSummary(userId);
  if (summary.tokensToday >= summary.dailyLimit) {
    throw new ApiError(429, "ai_quota_exceeded", "Daily AI token quota reached", {
      tokensToday: summary.tokensToday,
      dailyLimit: summary.dailyLimit,
    });
  }
}
