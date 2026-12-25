import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/server/security/api";
import { prisma } from "@/server/db";
import { publicModelCatalog } from "@/server/ai/registry";

interface AIHistoryRow {
  id: string;
  title: string;
  modelId: string | null;
  updatedAt: Date;
  lastMessage: string | null;
}

/** GET /api/ai/conversations — the user's AI conversations. */
export const GET = withApi(
  async ({ auth }) => {
    // Fetch each conversation's latest message with a LATERAL join backed by
    // AIMessage(conversationId, createdAt). The previous nested Prisma `take: 1`
    // loaded every AI message for the user's conversations to pick the newest.
    const conversations = await prisma.$queryRaw<AIHistoryRow[]>`
      SELECT c."id", c."title", c."modelId", c."updatedAt",
             lm."content" AS "lastMessage"
      FROM "AIConversation" c
      LEFT JOIN LATERAL (
        SELECT m."content"
        FROM "AIMessage" m
        WHERE m."conversationId" = c."id"
        ORDER BY m."createdAt" DESC
        LIMIT 1
      ) lm ON true
      WHERE c."userId" = ${auth!.userId} AND c."deletedAt" IS NULL
      ORDER BY c."updatedAt" DESC
    `;
    return NextResponse.json({
      conversations: conversations.map((c) => ({
        id: c.id,
        title: c.title,
        modelId: c.modelId,
        updatedAt: c.updatedAt,
        lastMessage: c.lastMessage?.slice(0, 120) ?? null,
      })),
    });
  },
  { auth: true }
);

const createSchema = z.object({
  title: z.string().max(100).default("New conversation"),
  providerKey: z.string().max(32).optional(),
  modelKey: z.string().max(64).optional(),
  systemPrompt: z.string().max(4000).optional(),
});

/** POST /api/ai/conversations — create a conversation with a model binding. */
export const POST = withApi(
  async ({ auth, body }) => {
    const input = body!;
    let modelId: string | null = null;
    if (input.providerKey || input.modelKey) {
      if (!input.providerKey) {
        return NextResponse.json(
          { error: { code: "bad_request", message: "providerKey is required when modelKey is provided" } },
          { status: 400 }
        );
      }
      // Bind to a DB AIModel row matching the live catalog (provider/model keys).
      const catalog = publicModelCatalog();
      const entry = catalog.find(
        (m) => m.provider === input.providerKey && (!input.modelKey || m.modelKey === input.modelKey)
      );
      if (!entry) {
        return NextResponse.json(
          { error: { code: "bad_request", message: "Unknown provider or model" } },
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
      modelId = model.id;
    }
    const conversation = await prisma.aIConversation.create({
      data: {
        userId: auth!.userId,
        title: input.title,
        modelId,
        systemPrompt: input.systemPrompt,
      },
      select: { id: true, title: true, modelId: true },
    });
    return NextResponse.json({ conversation });
  },
  { auth: true, body: createSchema }
);
