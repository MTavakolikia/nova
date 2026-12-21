import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/server/security/api";
import { prisma } from "@/server/db";
import { usageSummary } from "@/server/ai/usage";
import { publicModelCatalog } from "@/server/ai/registry";
import { audit } from "@/server/audit";

/** GET /api/ai/usage — usage history for the caller. */
export const GET = withApi(
  async ({ auth, req }) => {
    const url = new URL(req.url);
    const days = Math.min(90, Math.max(1, Number(url.searchParams.get("days") ?? 30)));
    const since = new Date(Date.now() - days * 24 * 3600 * 1000);
    const rows = await prisma.aIUsage.findMany({
      where: { userId: auth!.userId, createdAt: { gte: since } },
      orderBy: { createdAt: "desc" },
      take: 500,
      select: { provider: true, model: true, purpose: true, tokensIn: true, tokensOut: true, costEstimate: true, createdAt: true },
    });
    return NextResponse.json({ summary: await usageSummary(auth!.userId), rows });
  },
  { auth: true }
);

const settingsSchema = z.object({
  dailyTokenLimit: z.number().int().min(1000).max(10_000_000).optional(),
  allowTools: z.boolean().optional(),
  providerConsent: z.boolean().optional(),
  retentionDays: z.number().int().min(1).max(365).optional(),
  defaultProvider: z.string().max(32).optional(),
  defaultModel: z.string().max(64).optional(),
});

/** PATCH /api/ai/usage — AI settings (quotas, tools, consent, retention). */
export const PATCH = withApi(
  async ({ auth, body, ip }) => {
    const input = body!;
    let defaultModelId: string | undefined;
    if (input.defaultProvider || input.defaultModel) {
      if (!input.defaultProvider || !input.defaultModel) {
        return NextResponse.json(
          { error: { code: "bad_request", message: "defaultProvider and defaultModel must be provided together" } },
          { status: 400 }
        );
      }
      const entry = publicModelCatalog().find(
        (m) => m.provider === input.defaultProvider && m.modelKey === input.defaultModel
      );
      if (!entry) {
        return NextResponse.json(
          { error: { code: "bad_request", message: "Unknown default provider or model" } },
          { status: 400 }
        );
      }
      const provider = await prisma.aIProvider.upsert({
        where: { key: entry.provider },
        update: { enabled: true, displayName: entry.providerName },
        create: { key: entry.provider, displayName: entry.providerName },
      });
      const model = await prisma.aIModel.upsert({
        where: { providerId_modelKey: { providerId: provider.id, modelKey: entry.modelKey } },
        update: {
          enabled: true,
          displayName: entry.displayName,
          contextWindow: entry.contextWindow,
          supportsTools: entry.supportsTools,
          supportsVision: entry.supportsVision,
        },
        create: {
          providerId: provider.id,
          modelKey: entry.modelKey,
          displayName: entry.displayName,
          contextWindow: entry.contextWindow,
          supportsTools: entry.supportsTools,
          supportsVision: entry.supportsVision,
        },
      });
      defaultModelId = model.id;
    }
    await prisma.userAISettings.upsert({
      where: { userId: auth!.userId },
      update: {
        ...(input.dailyTokenLimit !== undefined ? { dailyTokenLimit: input.dailyTokenLimit } : {}),
        ...(input.allowTools !== undefined ? { allowTools: input.allowTools } : {}),
        ...(input.providerConsent !== undefined ? { providerConsent: input.providerConsent } : {}),
        ...(input.retentionDays !== undefined ? { retentionDays: input.retentionDays } : {}),
        ...(defaultModelId ? { defaultModelId } : {}),
      },
      create: {
        userId: auth!.userId,
        ...(input.dailyTokenLimit !== undefined ? { dailyTokenLimit: input.dailyTokenLimit } : {}),
        ...(input.allowTools !== undefined ? { allowTools: input.allowTools } : {}),
        ...(input.providerConsent !== undefined ? { providerConsent: input.providerConsent } : {}),
        ...(input.retentionDays !== undefined ? { retentionDays: input.retentionDays } : {}),
        ...(defaultModelId ? { defaultModelId } : {}),
      },
    });
    await audit(auth!.userId, "AI_SETTINGS_UPDATED", { ip, meta: { keys: Object.keys(input) } });
    return NextResponse.json({ ok: true });
  },
  { auth: true, body: settingsSchema }
);

/** DELETE /api/ai/usage — clear the caller's AI history (retention control). */
export const DELETE = withApi(
  async ({ auth, ip }) => {
    await prisma.aIMessage.deleteMany({
      where: { conversation: { userId: auth!.userId } },
    });
    await prisma.aIConversation.updateMany({
      where: { userId: auth!.userId, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    await prisma.aIExecution.deleteMany({ where: { userId: auth!.userId } });
    await prisma.aIUsage.deleteMany({ where: { userId: auth!.userId } });
    await prisma.userAISettings.updateMany({
      where: { userId: auth!.userId },
      data: { defaultModelId: null },
    });
    await audit(auth!.userId, "AI_HISTORY_CLEARED", { ip });
    return NextResponse.json({ ok: true });
  },
  { auth: true }
);
