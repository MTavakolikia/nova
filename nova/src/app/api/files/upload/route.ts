import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { withApi } from "@/server/security/api";
import { prisma } from "@/server/db";
import { putObject, deleteObject, randomObjectKey, detectFileFamily, scanFile, isValidExt } from "@/server/storage";
import { audit } from "@/server/audit";

/**
 * POST /api/files/upload — multipart upload.
 *
 * Security controls:
 *  - authentication required; per-user rate limit and 50MB size cap
 *  - extension AND magic-byte signature validation (mismatch → reject)
 *  - unpredictable storage keys; user filename never touches the path
 *  - malware scan pipeline (structural check by default; MALWARE_SCAN_URL
 *    integrates an external scanner)
 *  - object stays private; download requires conversation-membership authz
 */
export const POST = withApi(
  async ({ auth, req, ip }) => {
    const form = await req.formData().catch(() => null);
    if (!form) {
      return NextResponse.json({ error: { code: "bad_request", message: "multipart/form-data required" } }, { status: 400 });
    }
    const file = form.get("file");
    if (!(file instanceof File)) {
      return NextResponse.json({ error: { code: "bad_request", message: "file field required" } }, { status: 400 });
    }
    if (file.size <= 0 || file.size > 50 * 1024 * 1024) {
      return NextResponse.json({ error: { code: "file_too_large", message: "File must be between 1 byte and 50 MB" } }, { status: 413 });
    }
    const name = (file.name || "file").slice(0, 255);
    const ext = name.includes(".") ? name.split(".").pop()! : "";
    if (!isValidExt(ext)) {
      return NextResponse.json({ error: { code: "unsupported_type", message: "File type not allowed" } }, { status: 415 });
    }
    const buffer = Buffer.from(await file.arrayBuffer());

    // Magic-byte signature check
    const family = detectFileFamily(buffer);
    const imageExts = new Set(["jpg", "jpeg", "png", "gif", "webp", "avif"]);
    const videoExts = new Set(["mp4", "webm", "mov"]);
    const audioExts = new Set(["mp3", "ogg", "wav", "m4a", "opus"]);
    const zipExts = new Set(["zip", "docx", "xlsx", "pptx"]);
    if (family === null || family === "other") {
      return NextResponse.json({ error: { code: "unsupported_type", message: "File content does not match an allowed type" } }, { status: 415 });
    }
    if ((imageExts.has(ext) && family !== "image") ||
        (videoExts.has(ext) && family !== "video") ||
        (audioExts.has(ext) && family !== "audio") ||
        (ext === "pdf" && family !== "pdf") ||
        (zipExts.has(ext) && family !== "zip") ||
        (["txt", "md", "csv", "json", "doc", "xls", "ppt"].includes(ext) && family !== "text" && family !== "pdf" && family !== "zip")) {
      return NextResponse.json({ error: { code: "signature_mismatch", message: "File content does not match its extension" } }, { status: 415 });
    }

    // Deduplicate identical uploads by the same owner (content-addressed).
    const checksum = createHash("sha256").update(buffer).digest("hex");
    const existing = await prisma.fileAsset.findFirst({
      where: {
        ownerId: auth!.userId,
        checksum,
        size: buffer.length,
        deletedAt: null,
        scanStatus: { not: "FLAGGED" },
      },
      select: { id: true, name: true, mimeType: true, size: true, width: true, height: true },
    });
    if (existing) {
      return NextResponse.json({ file: existing, deduplicated: true });
    }

    const key = randomObjectKey(name);
    // Scan BEFORE persisting to storage so rejected uploads never leave blobs.
    const scanStatus = await scanFile(key, buffer);
    if (scanStatus === "FLAGGED") {
      await audit(auth!.userId, "FILE_FLAGGED", { ip, meta: { size: buffer.length } });
      return NextResponse.json({ error: { code: "scan_flagged", message: "File failed security scanning" } }, { status: 422 });
    }

    const stored = await putObject(buffer, key);

    // Image dimensions (only for PNG/JPEG/GIF via quick header parse)
    let width: number | null = null;
    let height: number | null = null;
    if (family === "image") {
      const dims = imageDimensions(buffer);
      width = dims?.width ?? null;
      height = dims?.height ?? null;
    }

    let asset;
    try {
      asset = await prisma.fileAsset.create({
        data: {
          ownerId: auth!.userId,
          storageKey: stored.key,
          name,
          mimeType: file.type || guessMime(ext),
          size: stored.size,
          checksum: stored.checksum,
          width,
          height,
          scanStatus,
        },
        select: { id: true, name: true, mimeType: true, size: true, width: true, height: true },
      });
    } catch (err) {
      // Never leave an orphan object when the metadata write fails.
      await deleteObject(stored.key).catch(() => {});
      throw err;
    }
    await audit(auth!.userId, "FILE_UPLOAD", { ip, meta: { size: stored.size, mime: asset.mimeType } });
    return NextResponse.json({ file: asset });
  },
  { auth: true, rateLimit: "fileUpload", userRateLimit: "fileUpload" }
);

function guessMime(ext: string): string {
  const map: Record<string, string> = {
    jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif",
    webp: "image/webp", avif: "image/avif", mp4: "video/mp4", webm: "video/webm",
    mov: "video/quicktime", mp3: "audio/mpeg", ogg: "audio/ogg", wav: "audio/wav",
    m4a: "audio/mp4", opus: "audio/opus", pdf: "application/pdf", txt: "text/plain",
    md: "text/markdown", csv: "text/csv", json: "application/json", zip: "application/zip",
  };
  return map[ext] ?? "application/octet-stream";
}

function imageDimensions(buf: Buffer): { width: number; height: number } | null {
  try {
    // PNG IHDR: signature (8) + length (4) + "IHDR" (4) + width (4) + height (4)
    if (
      buf.length > 24 &&
      buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) &&
      buf.subarray(12, 16).toString("latin1") === "IHDR"
    ) {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
    // JPEG SOF
    if (buf[0] === 0xff && buf[1] === 0xd8) {
      let offset = 2;
      while (offset < buf.length - 8) {
        if (buf[offset] !== 0xff) break;
        const marker = buf[offset + 1]!;
        const len = buf.readUInt16BE(offset + 2);
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          return { height: buf.readUInt16BE(offset + 5), width: buf.readUInt16BE(offset + 7) };
        }
        offset += 2 + len;
      }
    }
    // GIF
    if (buf.subarray(0, 3).toString("latin1") === "GIF") {
      return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
    }
  } catch { /* fallthrough */ }
  return null;
}
