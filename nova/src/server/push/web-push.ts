import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  createPublicKey,
  hkdfSync,
  randomBytes,
  sign,
  type KeyObject,
} from "node:crypto";

/**
 * Minimal, dependency-free Web Push implementation (RFC 8030 / RFC 8291 /
 * RFC 8292). Uses Node's built-in P-256 ECDH, HKDF-SHA256, AES-128-GCM and
 * ES256 JWT signing. Kept dependency-free so self-hosted deployments do not
 * pull a large transitive tree for ~120 lines of standard crypto.
 */

export interface PushSubscriptionKeys {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface VapidConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

const encoder = new TextEncoder();

export function base64UrlEncode(input: Uint8Array | Buffer | string): string {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : Buffer.from(input);
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function base64UrlDecode(value: string): Buffer {
  if (!/^[A-Za-z0-9_-]+={0,2}$/.test(value)) {
    throw new Error("Invalid base64url value");
  }
  const padded = value + "=".repeat((4 - (value.length % 4)) % 4);
  return Buffer.from(padded.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

function hkdf(ikm: Buffer, salt: Buffer, info: Buffer, length: number): Buffer {
  return Buffer.from(hkdfSync("sha256", ikm, salt, info, length));
}

/**
 * Encrypts a push payload per RFC 8291 using the aes128gcm content encoding.
 * Payloads are assumed to fit in a single record (our notifications are capped
 * well below the 3993-byte limit); oversized payloads throw.
 */
export function encryptPushPayload(
  plaintext: Buffer,
  p256dhBase64Url: string,
  authSecretBase64Url: string
): Buffer {
  const uaPublic = base64UrlDecode(p256dhBase64Url);
  const authSecret = base64UrlDecode(authSecretBase64Url);
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) {
    throw new Error("Invalid subscription p256dh key");
  }
  if (authSecret.length < 16) {
    throw new Error("Invalid subscription auth secret");
  }
  if (plaintext.length > 3800) {
    throw new Error("Push payload too large");
  }

  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey(); // uncompressed 65 bytes
  const sharedSecret = ecdh.computeSecret(uaPublic);
  const salt = randomBytes(16);

  const keyInfo = Buffer.concat([
    Buffer.from("WebPush: info\0", "utf8"),
    uaPublic,
    asPublic,
  ]);
  const ikm = hkdf(sharedSecret, authSecret, keyInfo, 32);
  const cek = hkdf(ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0", "utf8"), 16);
  const nonce = hkdf(ikm, salt, Buffer.from("Content-Encoding: nonce\0", "utf8"), 12);

  // Single (final) record: payload || 0x02 padding delimiter.
  const record = Buffer.concat([plaintext, Buffer.from([0x02])]);
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  // RFC 8291 uses an empty AAD for aes128gcm records.
  cipher.setAAD(Buffer.alloc(0));
  const ciphertext = Buffer.concat([cipher.update(record), cipher.final(), cipher.getAuthTag()]);

  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096, 0);
  const header = Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic]);
  return Buffer.concat([header, ciphertext]);
}

function privateKeyToObject(privateKeyBase64UrlOrPem: string, publicKeyBase64Url: string): KeyObject {
  if (privateKeyBase64UrlOrPem.includes("BEGIN")) {
    return createPrivateKey(privateKeyBase64UrlOrPem.replace(/\\n/g, "\n"));
  }
  const d = base64UrlDecode(privateKeyBase64UrlOrPem.trim());
  if (d.length !== 32) throw new Error("VAPID private key must be 32 bytes (base64url) or PEM");
  const publicKey = base64UrlDecode(publicKeyBase64Url.trim());
  if (publicKey.length !== 65 || publicKey[0] !== 0x04) {
    throw new Error("VAPID public key must be an uncompressed P-256 point (65 bytes, base64url)");
  }
  // Derive the public point from the private scalar (never trust the supplied
  // public key to be consistent with the private key).
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(d);
  const derived = ecdh.getPublicKey();
  const x = derived.subarray(1, 33).toString("base64url");
  const y = derived.subarray(33, 65).toString("base64url");
  const jwk = { kty: "EC", crv: "P-256", d: d.toString("base64url"), x, y };
  return createPrivateKey({ key: jwk, format: "jwk" });
}

export function buildVapidAuthHeader(
  endpoint: string,
  config: VapidConfig,
  now: number = Date.now()
): string {
  const audience = new URL(endpoint).origin;
  const header = base64UrlEncode(JSON.stringify({ typ: "JWT", alg: "ES256" }));
  const payload = base64UrlEncode(
    JSON.stringify({
      aud: audience,
      exp: Math.floor(now / 1000) + 12 * 60 * 60,
      sub: config.subject,
    })
  );
  const signingInput = `${header}.${payload}`;
  const key = privateKeyToObject(config.privateKey, config.publicKey);
  // Verify the public key matches the private key before signing.
  const derivedPublic = createPublicKey(key).export({ format: "jwk" });
  const expectedPublic = base64UrlDecode(config.publicKey.trim());
  if (expectedPublic.length === 65) {
    const x = expectedPublic.subarray(1, 33).toString("base64url");
    const y = expectedPublic.subarray(33, 65).toString("base64url");
    if (derivedPublic.x !== x || derivedPublic.y !== y) {
      throw new Error("VAPID public key does not match private key");
    }
  }
  const signature = sign("sha256", Buffer.from(signingInput, "utf8"), {
    key,
    dsaEncoding: "ieee-p1363",
  });
  const jwt = `${signingInput}.${base64UrlEncode(signature)}`;
  return `vapid t=${jwt}, k=${config.publicKey.trim()}`;
}

export interface BuiltPushRequest {
  headers: Record<string, string>;
  body: Buffer;
}

export function buildPushRequest(input: {
  subscription: PushSubscriptionKeys;
  payload: unknown;
  vapid: VapidConfig;
  ttlSeconds?: number;
  urgency?: "very-low" | "low" | "normal" | "high";
  topic?: string;
  now?: number;
}): BuiltPushRequest {
  const plaintext = Buffer.from(JSON.stringify(input.payload), "utf8");
  const body = encryptPushPayload(plaintext, input.subscription.p256dh, input.subscription.auth);
  const headers: Record<string, string> = {
    Authorization: buildVapidAuthHeader(input.subscription.endpoint, input.vapid, input.now),
    "Content-Encoding": "aes128gcm",
    "Content-Type": "application/octet-stream",
    TTL: String(Math.max(0, Math.floor(input.ttlSeconds ?? 24 * 60 * 60))),
    Urgency: input.urgency ?? "normal",
  };
  if (input.topic) headers.Topic = input.topic.slice(0, 32);
  return { headers, body };
}

export { encoder as pushEncoder };
