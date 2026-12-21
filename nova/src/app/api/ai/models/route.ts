import { NextResponse } from "next/server";
import { withApi } from "@/server/security/api";
import { publicModelCatalog } from "@/server/ai/registry";
import { usageSummary } from "@/server/ai/usage";
import { prisma } from "@/server/db";

/** GET /api/ai/models — client-safe model catalog + current usage. */
export const GET = withApi(
  async ({ auth }) => {
    const settings = await prisma.userAISettings.findUnique({
      where: { userId: auth!.userId },
      select: { defaultModelId: true, dailyTokenLimit: true, allowTools: true, providerConsent: true },
    });
    return NextResponse.json({
      models: publicModelCatalog(),
      usage: await usageSummary(auth!.userId),
      settings,
    });
  },
  { auth: true }
);
