import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/server/security/api";
import { prisma } from "@/server/db";
import { audit } from "@/server/audit";

const patchSchema = z.object({
  name: z.string().trim().min(1).max(40).optional(),
  emoji: z.string().trim().min(1).max(8).optional(),
  orderIdx: z.number().int().min(0).max(1000).optional(),
});

/** PATCH /api/folders/:id — rename, change emoji or reorder own folder. */
export const PATCH = withApi(
  async ({ auth, body, params, ip }) => {
    const id = params.id!;
    const existing = await prisma.chatFolder.findFirst({
      where: { id, userId: auth!.userId },
      select: { id: true },
    });
    if (!existing) {
      return NextResponse.json({ error: { code: "not_found", message: "Folder not found" } }, { status: 404 });
    }
    const folder = await prisma.chatFolder.update({
      where: { id },
      data: body!,
      select: { id: true, name: true, emoji: true, orderIdx: true },
    });
    await audit(auth!.userId, "FOLDER_UPDATED", { ip, targetId: id, targetType: "folder" });
    return NextResponse.json({ folder });
  },
  { auth: true, body: patchSchema, rateLimit: "defaultApi" }
);

/** DELETE /api/folders/:id — delete folder; member assignments are cleared. */
export const DELETE = withApi(
  async ({ auth, params, ip }) => {
    const id = params.id!;
    const existing = await prisma.chatFolder.findFirst({
      where: { id, userId: auth!.userId },
      select: { id: true },
    });
    if (!existing) {
      return NextResponse.json({ error: { code: "not_found", message: "Folder not found" } }, { status: 404 });
    }
    // Clear references first: SQLite foreign keys are enabled, but explicit
    // cleanup also works for deployments where FK cascades are disabled.
    await prisma.conversationMember.updateMany({
      where: { folderId: id, userId: auth!.userId },
      data: { folderId: null },
    });
    await prisma.chatFolder.delete({ where: { id } });
    await audit(auth!.userId, "FOLDER_DELETED", { ip, targetId: id, targetType: "folder" });
    return NextResponse.json({ ok: true });
  },
  { auth: true }
);
