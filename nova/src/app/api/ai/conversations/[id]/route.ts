import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/server/security/api";
import { prisma } from "@/server/db";


/** GET /api/ai/conversations/:id — message history (newest last). */
export const GET = withApi(
  async ({ auth, params }) => {
    const id = params.id!;
    const conversation = await prisma.aIConversation.findFirst({
      where: { id, userId: auth!.userId, deletedAt: null },
      select: {
        id: true, title: true, modelId: true, systemPrompt: true,
        messages: {
          select: { id: true, role: true, content: true, model: true, tokensIn: true, tokensOut: true, createdAt: true },
          orderBy: { createdAt: "asc" },
          take: 200,
        },
      },
    });
    if (!conversation) {
      return NextResponse.json({ error: { code: "not_found", message: "Conversation not found" } }, { status: 404 });
    }
    // Tool rows are internal — surface only user/assistant messages.
    const messages = conversation.messages.filter((m) => m.role !== "tool");
    return NextResponse.json({ conversation: { ...conversation, messages } });
  },
  { auth: true }
);

const patchSchema = z.object({
  title: z.string().max(100).optional(),
  systemPrompt: z.string().max(4000).nullable().optional(),
  providerKey: z.string().max(32).optional(),
  modelKey: z.string().max(64).optional(),
});

/** PATCH — rename or change model binding. */
export const PATCH = withApi(
  async ({ auth, body, params }) => {
    const id = params.id!;
    const conversation = await prisma.aIConversation.findFirst({
      where: { id, userId: auth!.userId, deletedAt: null },
      select: { id: true },
    });
    if (!conversation) {
      return NextResponse.json({ error: { code: "not_found", message: "Conversation not found" } }, { status: 404 });
    }
    const input = body!;
    let modelId: string | undefined;
    if (input.providerKey && input.modelKey) {
      const provider = await prisma.aIProvider.upsert({
        where: { key: input.providerKey },
        update: {},
        create: { key: input.providerKey, displayName: input.providerKey },
      });
      const model = await prisma.aIModel.upsert({
        where: { providerId_modelKey: { providerId: provider.id, modelKey: input.modelKey } },
        update: {},
        create: { providerId: provider.id, modelKey: input.modelKey, displayName: input.modelKey },
      });
      modelId = model.id;
    }
    const updated = await prisma.aIConversation.update({
      where: { id },
      data: {
        ...(input.title ? { title: input.title } : {}),
        ...(input.systemPrompt !== undefined ? { systemPrompt: input.systemPrompt ?? null } : {}),
        ...(modelId ? { modelId } : {}),
      },
      select: { id: true, title: true, modelId: true, systemPrompt: true },
    });
    return NextResponse.json({ conversation: updated });
  },
  { auth: true, body: patchSchema }
);

/** DELETE — soft-delete the conversation (retention policy applies too). */
export const DELETE = withApi(
  async ({ auth, params }) => {
    const id = params.id!;
    await prisma.aIConversation.updateMany({
      where: { id, userId: auth!.userId },
      data: { deletedAt: new Date() },
    });
    return NextResponse.json({ ok: true });
  },
  { auth: true }
);
