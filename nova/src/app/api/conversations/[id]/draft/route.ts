import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/server/security/api";
import { prisma } from "@/server/db";
import { requireMembership } from "@/server/policies/conversations";


const draftSchema = z.object({ content: z.string().max(20000) });

/** GET/PUT per-user draft for a conversation. */
export const GET = withApi(
  async ({ auth, params }) => {
    const id = params.id!;
    await requireMembership(id, auth!.userId);
    const draft = await prisma.messageDraft.findUnique({
      where: { userId_conversationId: { userId: auth!.userId, conversationId: id } },
      select: { content: true, updatedAt: true },
    });
    return NextResponse.json({ draft: draft ?? { content: "", updatedAt: null } });
  },
  { auth: true }
);

export const PUT = withApi(
  async ({ auth, body, params }) => {
    const id = params.id!;
    await requireMembership(id, auth!.userId);
    await prisma.messageDraft.upsert({
      where: { userId_conversationId: { userId: auth!.userId, conversationId: id } },
      update: { content: body!.content },
      create: { userId: auth!.userId, conversationId: id, content: body!.content },
    });
    return NextResponse.json({ ok: true });
  },
  { auth: true, body: draftSchema }
);
