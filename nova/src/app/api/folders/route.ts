import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/server/security/api";
import { prisma } from "@/server/db";
import { audit } from "@/server/audit";

const createSchema = z.object({
  name: z.string().trim().min(1).max(40),
  emoji: z.string().trim().min(1).max(8).optional(),
});

/** GET /api/folders — the caller's chat folders (ordered). */
export const GET = withApi(
  async ({ auth }) => {
    const folders = await prisma.chatFolder.findMany({
      where: { userId: auth!.userId },
      orderBy: [{ orderIdx: "asc" }, { id: "asc" }],
      select: { id: true, name: true, emoji: true, orderIdx: true },
    });
    return NextResponse.json({ folders });
  },
  { auth: true }
);

/** POST /api/folders — create a chat folder (max 20 per user). */
export const POST = withApi(
  async ({ auth, body, ip }) => {
    const input = body!;
    const count = await prisma.chatFolder.count({ where: { userId: auth!.userId } });
    if (count >= 20) {
      return NextResponse.json(
        { error: { code: "folder_limit", message: "You can create up to 20 folders" } },
        { status: 409 }
      );
    }
    const last = await prisma.chatFolder.findFirst({
      where: { userId: auth!.userId },
      orderBy: { orderIdx: "desc" },
      select: { orderIdx: true },
    });
    const folder = await prisma.chatFolder.create({
      data: {
        userId: auth!.userId,
        name: input.name,
        emoji: input.emoji ?? "📁",
        orderIdx: (last?.orderIdx ?? -1) + 1,
      },
      select: { id: true, name: true, emoji: true, orderIdx: true },
    });
    await audit(auth!.userId, "FOLDER_CREATED", { ip, targetId: folder.id, targetType: "folder" });
    return NextResponse.json({ folder });
  },
  { auth: true, body: createSchema, rateLimit: "defaultApi", userRateLimit: "defaultApi" }
);
