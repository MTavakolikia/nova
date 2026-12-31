import { describe, expect, it } from "vitest";
import { createECDH, createDecipheriv, createPublicKey, hkdfSync, randomBytes, verify } from "node:crypto";
import {
  base64UrlDecode,
  base64UrlEncode,
  buildPushRequest,
  buildVapidAuthHeader,
  encryptPushPayload,
} from "@/server/push/web-push";

function makeVapid() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const publicKey = base64UrlEncode(ecdh.getPublicKey());
  // d is the 32-byte private scalar; derive raw 32 bytes from the JWK.
  const priv = ecdh.getPrivateKey();
  const padded = Buffer.alloc(32);
  priv.copy(padded, 32 - priv.length);
  return { publicKey, privateKey: base64UrlEncode(padded), subject: "mailto:test@nova.example" };
}

function makeSubscription() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    ecdh,
    auth: base64UrlEncode(randomBytes(16)),
    p256dh: base64UrlEncode(ecdh.getPublicKey()),
    endpoint: "https://push.example.test/send/abc",
  };
}

describe("web push crypto (RFC 8291 / 8292)", () => {
  it("encrypts a payload that the subscription can decrypt", () => {
    const sub = makeSubscription();
    const plaintext = Buffer.from(JSON.stringify({ title: "Nova", body: "hello" }), "utf8");
    const body = encryptPushPayload(plaintext, sub.p256dh, sub.auth);

    // Parse aes128gcm framing: 16 salt + 4 rs + 1 idlen + 65 as_public + ciphertext.
    const salt = body.subarray(0, 16);
    const rs = body.readUInt32BE(16);
    expect(rs).toBe(4096);
    const idlen = body[20]!;
    expect(idlen).toBe(65);
    const asPublic = body.subarray(21, 86);
    const ciphertext = body.subarray(86);

    const shared = sub.ecdh.computeSecret(asPublic);
    const hkdf = (ikm: Buffer, s: Buffer, info: Buffer, len: number) =>
      Buffer.from(hkdfSync("sha256", ikm, s, info, len));
    const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), Buffer.from(sub.ecdh.getPublicKey()), asPublic]);
    const ikm = hkdf(shared, Buffer.from(sub.auth, "base64url"), keyInfo, 32);
    const cek = hkdf(ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
    const nonce = hkdf(ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12);

    const tag = ciphertext.subarray(ciphertext.length - 16);
    const data = ciphertext.subarray(0, ciphertext.length - 16);
    const decipher = createDecipheriv("aes-128-gcm", cek, nonce);
    decipher.setAAD(Buffer.alloc(0));
    decipher.setAuthTag(tag);
    const record = Buffer.concat([decipher.update(data), decipher.final()]);
    expect(record[record.length - 1]).toBe(0x02);
    expect(JSON.parse(record.subarray(0, record.length - 1).toString("utf8"))).toEqual({
      title: "Nova",
      body: "hello",
    });
  });

  it("rejects malformed subscription keys and oversized payloads", () => {
    const sub = makeSubscription();
    expect(() => encryptPushPayload(Buffer.from("x"), base64UrlEncode(randomBytes(10)), sub.auth)).toThrow(
      /p256dh/
    );
    expect(() => encryptPushPayload(Buffer.from("x"), sub.p256dh, base64UrlEncode(randomBytes(4)))).toThrow(
      /auth secret/
    );
    expect(() => encryptPushPayload(Buffer.alloc(4000), sub.p256dh, sub.auth)).toThrow(/too large/);
  });

  it("builds a verifiable ES256 VAPID authorization header", () => {
    const vapid = makeVapid();
    const sub = makeSubscription();
    const header = buildVapidAuthHeader(sub.endpoint, vapid, Date.UTC(2026, 0, 1));
    expect(header.startsWith("vapid t=")).toBe(true);
    const jwt = header.slice("vapid t=".length).split(",")[0]!;
    const [h, p, s] = jwt.split(".");
    expect(JSON.parse(Buffer.from(h!, "base64url").toString())).toEqual({ typ: "JWT", alg: "ES256" });
    const claims = JSON.parse(Buffer.from(p!, "base64url").toString());
    expect(claims.aud).toBe("https://push.example.test");
    expect(claims.sub).toBe(vapid.subject);
    expect(claims.exp).toBe(Math.floor(Date.UTC(2026, 0, 1) / 1000) + 12 * 60 * 60);

    const pub = createPublicKey({
      key: {
        kty: "EC",
        crv: "P-256",
        x: base64UrlDecode(vapid.publicKey).subarray(1, 33).toString("base64url"),
        y: base64UrlDecode(vapid.publicKey).subarray(33, 65).toString("base64url"),
      },
      format: "jwk",
    });
    const sig = base64UrlDecode(s!);
    expect(verify("sha256", Buffer.from(`${h}.${p}`), { key: pub, dsaEncoding: "ieee-p1363" }, sig)).toBe(true);
  });

  it("rejects mismatched VAPID key pairs and invalid base64url", () => {
    const a = makeVapid();
    const b = makeVapid();
    const sub = makeSubscription();
    expect(() => buildVapidAuthHeader(sub.endpoint, { ...a, publicKey: b.publicKey })).toThrow(/does not match/);
    expect(() => base64UrlDecode("not valid!")).toThrow(/Invalid base64url/);
  });

  it("builds push HTTP request headers and body", () => {
    const vapid = makeVapid();
    const sub = makeSubscription();
    const req = buildPushRequest({
      subscription: sub,
      payload: { title: "Hi", body: "There" },
      vapid,
      urgency: "low",
      ttlSeconds: 120,
      topic: "conv-123",
    });
    expect(req.headers["Content-Encoding"]).toBe("aes128gcm");
    expect(req.headers["Content-Type"]).toBe("application/octet-stream");
    expect(req.headers.TTL).toBe("120");
    expect(req.headers.Urgency).toBe("low");
    expect(req.headers.Topic).toBe("conv-123");
    expect(req.headers.Authorization).toMatch(/^vapid t=/);
    expect(req.body.length).toBeGreaterThan(86);
  });
});
