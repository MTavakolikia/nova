import { NextRequest, NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { withApi } from "@/server/security/api";
import { prisma } from "@/server/db";
import { getObject } from "@/server/storage";
import { canAccessFile } from "@/server/policies/conversations";


/**
 * GET /api/files/:id — authenticated download.
 * Access requires: the file is your own upload, OR the file is an attachment
 * in a conversation you are a member of. Signed URL logic applies at the
 * storage layer for S3 (docs/deployment.md); local driver streams through
 * this authorized endpoint only.
 */
export const GET = withApi(
  async ({ auth, params, req }) => {
    const id = params.id!;
    const ok = await canAccessFile(id, auth!.userId);
    if (!ok) {
      return NextResponse.json({ error: { code: "not_found", message: "File not found" } }, { status: 404 });
    }
    const file = await prisma.fileAsset.findFirst({
      where: { id, deletedAt: null },
      select: { storageKey: true, name: true, mimeType: true, size: true, checksum: true, scanStatus: true },
    });
    if (!file || file.scanStatus === "FLAGGED") {
      return NextResponse.json({ error: { code: "not_found", message: "File not found" } }, { status: 404 });
    }
    const data = await getObject(file.storageKey);
    // Integrity check against the recorded checksum
    if (file.checksum && createHash("sha256").update(data).digest("hex") !== file.checksum) {
      return NextResponse.json({ error: { code: "integrity_error", message: "Stored object failed checksum" } }, { status: 500 });
    }
    const inline = new URL(req.url).searchParams.get("inline") === "1" && file.mimeType.startsWith("image/");
    return new NextResponse(new Uint8Array(data), {
      headers: {
        "content-type": file.mimeType,
        "content-length": String(data.length),
        "content-disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
        "cache-control": "private, max-age=3600",
        "x-content-type-options": "nosniff",
      },
    });
  },
  { auth: true }
);
