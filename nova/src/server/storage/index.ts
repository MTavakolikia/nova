import { createHash, createHmac, randomBytes } from "node:crypto";
import { mkdir, writeFile, readFile, stat, unlink } from "node:fs/promises";
import { dirname, join, normalize, resolve, sep } from "node:path";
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

/**
 * Authoritative MIME lookup by validated extension. Client-provided
 * `File.type` is never trusted for storage/content-type decisions: a browser
 * can claim `text/html` for a PNG or vice versa.
 */
export function mimeForExtension(ext: string): string {
  const map: Record<string, string> = {
    jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif",
    webp: "image/webp", avif: "image/avif", mp4: "video/mp4", webm: "video/webm",
    mov: "video/quicktime", mp3: "audio/mpeg", ogg: "audio/ogg", wav: "audio/wav",
    m4a: "audio/mp4", opus: "audio/opus", pdf: "application/pdf", txt: "text/plain",
    md: "text/markdown", csv: "text/csv", json: "application/json", zip: "application/zip",
    doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ppt: "application/vnd.ms-powerpoint", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  };
  return map[ext.toLowerCase()] ?? "application/octet-stream";
}

export async function putObject(data: Buffer, key: string): Promise<StoredObject> {
  const env = getEnv();
  if (data.length > MAX_FILE_BYTES) {
    throw new Error("file_too_large");
  }
  const checksum = createHash("sha256").update(data).digest("hex");
  if (env.STORAGE_DRIVER === "s3") {
    await s3Request(env, "PUT", key, data);
    return { key, size: data.length, checksum };
  }
  // Local driver — normalize against the base dir to defeat traversal.
  const target = resolveLocalPath(env.STORAGE_LOCAL_DIR, key);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, data, { mode: 0o600 });
  return { key, size: data.length, checksum };
}

export async function getObject(key: string): Promise<Buffer> {
  const env = getEnv();
  if (env.STORAGE_DRIVER === "s3") {
    const res = await s3Request(env, "GET", key);
    return Buffer.from(await res.arrayBuffer());
  }
  const target = resolveLocalPath(env.STORAGE_LOCAL_DIR, key);
  return readFile(target);
}

export async function objectExists(key: string): Promise<boolean> {
  const env = getEnv();
  if (env.STORAGE_DRIVER === "s3") {
    try {
      const res = await s3Request(env, "HEAD", key);
      return res.ok;
    } catch {
      return false;
    }
  }
  let target: string;
  try {
    target = resolveLocalPath(env.STORAGE_LOCAL_DIR, key);
  } catch {
    return false;
  }
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

export async function deleteObject(key: string): Promise<void> {
  const env = getEnv();
  if (env.STORAGE_DRIVER === "s3") {
    try {
      await s3Request(env, "DELETE", key);
    } catch { /* already gone */ }
    return;
  }
  const target = resolveLocalPath(env.STORAGE_LOCAL_DIR, key);
  try {
    await unlink(target);
  } catch { /* already gone */ }
}

function resolveLocalPath(dir: string, key: string): string {
  const base = resolve(process.cwd(), dir);
  const target = normalize(join(base, key));
  const prefix = base.endsWith(sep) ? base : base + sep;
  if (target !== base && !target.startsWith(prefix)) throw new Error("invalid_storage_key");
  return target;
}

// ---------------------------------------------------------------------------
// S3-compatible object storage (AWS Signature Version 4, path-style)
// ---------------------------------------------------------------------------

interface S3Env {
  S3_ENDPOINT?: string;
  S3_REGION?: string;
  S3_BUCKET?: string;
  S3_ACCESS_KEY_ID?: string;
  S3_SECRET_ACCESS_KEY?: string;
}

function sha256Hex(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data).digest();
}

function s3Url(env: S3Env, key: string): URL {
  const endpoint = (env.S3_ENDPOINT ?? "").replace(/\/+$/, "");
  const encodedKey = key.split("/").map(encodeURIComponent).join("/");
  return new URL(`${endpoint}/${encodeURIComponent(env.S3_BUCKET ?? "")}/${encodedKey}`);
}

async function s3Request(
  env: S3Env,
  method: "GET" | "PUT" | "DELETE" | "HEAD",
  key: string,
  body?: Buffer
): Promise<Response> {
  const url = s3Url(env, key);
  const region = env.S3_REGION ?? "us-east-1";
  const payloadHash = sha256Hex(body ?? "");
  const now = new Date();
  const amzDate = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const dateStamp = amzDate.slice(0, 8);
  const signedHeaders = "host;x-amz-content-sha256;x-amz-date";
  const canonicalHeaders =
    `host:${url.host}\n` +
    `x-amz-content-sha256:${payloadHash}\n` +
    `x-amz-date:${amzDate}\n`;
  const canonicalRequest = [
    method,
    url.pathname,
    url.searchParams.toString(),
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");
  const scope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    sha256Hex(canonicalRequest),
  ].join("\n");
  const kDate = hmac(`AWS4${env.S3_SECRET_ACCESS_KEY ?? ""}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, "s3");
  const kSigning = hmac(kService, "aws4_request");
  const signature = createHmac("sha256", kSigning).update(stringToSign).digest("hex");
  const authorization =
    `AWS4-HMAC-SHA256 Credential=${env.S3_ACCESS_KEY_ID}/${scope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const res = await fetch(url, {
    method,
    headers: {
      authorization,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
      ...(body ? { "content-type": "application/octet-stream" } : {}),
    },
    ...(body ? { body: new Uint8Array(body) } : {}),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok && !(method === "DELETE" && res.status === 404)) {
    throw new Error(`s3_${method.toLowerCase()}_failed_${res.status}`);
  }
  return res;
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
