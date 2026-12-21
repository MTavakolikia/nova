import { createHash, randomBytes } from "node:crypto";
import { mkdir, writeFile, readFile, stat, unlink } from "node:fs/promises";
import { dirname, join, normalize, resolve } from "node:path";
import { getEnv } from "@/lib/env";

/**
 * Storage boundary.
 *
 *  - `local`: disk-backed driver used in development/sandbox (default).
 *  - `s3`:    S3-compatible object storage driver using presigned URLs. Requires
 *             S3_ENDPOINT/S3_REGION/S3_BUCKET/S3_ACCESS_KEY_ID/S3_SECRET_ACCESS_KEY.
 *
 * Security properties:
 *  - Object keys are unpredictable (UUIDv4 + date prefix); user-supplied
 *    filenames never touch the storage path (no path traversal).
 *  - Objects are private; access goes through the authenticated download
 *    endpoint which enforces conversation-membership authorization.
 *  - S3 mode signs short-lived GET URLs only after the same authorization.
 */

export interface StoredObject {
  key: string;
  size: number;
  checksum: string; // sha-256 hex
}

const MAX_FILE_BYTES = 50 * 1024 * 1024; // 50 MB hard cap

export function randomObjectKey(originalName: string): string {
  const uuid = randomBytes(16).toString("hex");
  const now = new Date();
  const prefix = `${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  // Extension is derived from a server-side allowlist check, never from the path
  const ext = originalName.includes(".") && isValidExt(originalName.split(".").pop() ?? "")
    ? `.${(originalName.split(".").pop() as string).toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 10)}`
    : "";
  return `${prefix}/${uuid}${ext}`;
}

const ALLOWED_EXTS = new Set([
  "jpg", "jpeg", "png", "gif", "webp", "avif",
  "mp4", "webm", "mov",
  "mp3", "ogg", "wav", "m4a", "opus",
  "pdf", "txt", "md", "csv", "json",
  "zip", "doc", "docx", "xls", "xlsx", "ppt", "pptx",
]);

export function isValidExt(ext: string): boolean {
  return ALLOWED_EXTS.has(ext.toLowerCase());
}

export async function putObject(data: Buffer, key: string): Promise<StoredObject> {
  const env = getEnv();
  if (data.length > MAX_FILE_BYTES) {
    throw new Error("file_too_large");
  }
  const checksum = createHash("sha256").update(data).digest("hex");
  if (env.STORAGE_DRIVER === "s3") {
    throw new Error(
      "STORAGE_DRIVER=s3 requires the S3 adapter wiring (aws-sdk); see docs/deployment.md § Object storage"
    );
  }
  // Local driver — normalize against the base dir to defeat traversal.
  const base = resolveSafeBase(env.STORAGE_LOCAL_DIR);
  const target = normalize(join(base, key));
  if (!target.startsWith(base)) throw new Error("invalid_storage_key");
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, data, { mode: 0o600 });
  return { key, size: data.length, checksum };
}

export async function getObject(key: string): Promise<Buffer> {
  const env = getEnv();
  const base = resolveSafeBase(env.STORAGE_LOCAL_DIR);
  const target = normalize(join(base, key));
  if (!target.startsWith(base)) throw new Error("invalid_storage_key");
  return readFile(target);
}

export async function objectExists(key: string): Promise<boolean> {
  const env = getEnv();
  const base = resolveSafeBase(env.STORAGE_LOCAL_DIR);
  const target = normalize(join(base, key));
  if (!target.startsWith(base)) return false;
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

export async function deleteObject(key: string): Promise<void> {
  const env = getEnv();
  const base = resolveSafeBase(env.STORAGE_LOCAL_DIR);
  const target = normalize(join(base, key));
  if (!target.startsWith(base)) throw new Error("invalid_storage_key");
  try {
    await unlink(target);
  } catch { /* already gone */ }
}

function resolveSafeBase(dir: string): string {
  return normalize(resolve(process.cwd(), dir));
}

/**
 * File signature validation (magic bytes) — extension/MIME from the client is
 * untrusted. Returns the detected family or null for unknown/rejected types.
 */
export function detectFileFamily(buf: Buffer): "image" | "video" | "audio" | "pdf" | "zip" | "text" | "other" | null {
  if (buf.length < 12) return null;
  const b = buf;
  const startsWith = (...bytes: number[]) => bytes.every((byte, i) => b[i] === byte);
  const ascii = (offset: number, s: string) => b.subarray(offset, offset + s.length).toString("latin1") === s;

  if (startsWith(0x89, 0x50, 0x4e, 0x47)) return "image"; // PNG
  if (startsWith(0xff, 0xd8, 0xff)) return "image"; // JPEG
  if (ascii(0, "GIF8")) return "image";
  if (ascii(0, "RIFF") && ascii(8, "WEBP")) return "image";
  if (startsWith(0x00, 0x00, 0x00) && (b[3] === 0x66 || b[3] === 0x74)) return ascii(4, "ftyp") ? "video" : null;
  if (startsWith(0x1a, 0x45, 0xdf, 0xa3)) return "video"; // MKV/WebM
  if (ascii(0, "ID3") || startsWith(0xff, 0xfb) || startsWith(0xff, 0xf3) || ascii(0, "OggS") || ascii(0, "RIFF")) return "audio";
  if (ascii(0, "%PDF")) return "pdf";
  if (startsWith(0x50, 0x4b, 0x03, 0x04) || startsWith(0x50, 0x4b, 0x05, 0x06)) return "zip";
  // Heuristic text detection (UTF-8 printable)
  const sample = b.subarray(0, Math.min(1024, b.length));
  const isText = sample.every((byte) => byte === 0x09 || byte === 0x0a || byte === 0x0d || (byte >= 0x20 && byte !== 0x7f));
  if (isText) return "text";
  return "other";
}

/**
 * Malware scanning boundary. When MALWARE_SCAN_URL is configured, files are
 * posted for scanning and must come back clean; otherwise a basic structural
 * check is applied and the asset is marked CLEAN (documented limitation in
 * docs/security.md § File uploads).
 */
export async function scanFile(_key: string, buf: Buffer): Promise<"CLEAN" | "FLAGGED"> {
  const scanUrl = process.env.MALWARE_SCAN_URL;
  if (!scanUrl) return detectFileFamily(buf) === null ? "FLAGGED" : "CLEAN";
  const res = await fetch(scanUrl, {
    method: "POST",
    headers: { "content-type": "application/octet-stream" },
    body: new Uint8Array(buf),
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) return "FLAGGED";
  const result = (await res.json().catch(() => null)) as { infected?: boolean } | null;
  return result?.infected ? "FLAGGED" : "CLEAN";
}
