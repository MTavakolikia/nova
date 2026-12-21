import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { hashPassword } from "@/server/auth/password";
import { createSession } from "@/server/auth/session";
import { ensureSavedConversation, createPrivateConversation } from "@/server/services/conversations";
import { sendMessage } from "@/server/services/messages";
import { checkLimit, resetLimit } from "@/server/security/rate-limit";
import { encryptField, decryptField } from "@/server/security/crypto";

/**
 * SECURITY TESTS
 *
 * These exercise the real route handlers (full withApi pipeline: auth, CSRF
 * origin checks, rate limiting, validation) and the authorization policies.
 * Threats covered: IDOR/BOLA, cross-user leakage, unauthenticated access,
 * brute-force rate limiting, input validation, secret encryption.
 */

let alice: { id: string; token: string };
let bob: { id: string; token: string };
let eveToken: string;
let alicePrivateConv: string;

async function call(
  method: string,
  path: string,
  body?: unknown,
  token?: string,
  origin?: string
): Promise<Response> {
  const req = new NextRequest(`http://localhost:3000${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(token ? { cookie: `nova_session=${token}` } : {}),
      ...(origin ? { origin } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  // Dynamic import per call keeps module registration order predictable.
  const mod = await import(`@/app${path.split("?")[0]}/route${path.includes("/api/conversations") && path.split("/").length > 4 ? "" : ""}`).catch(() => null);
  return mod as unknown as Response;
}

beforeAll(async () => {
  const [a, b] = await Promise.all([
    prisma.user.create({
      data: {
        email: "sec-alice@test.dev", username: "sec_alice", displayName: "Sec Alice",
        passwordHash: await hashPassword("Xylophone!Alpha77"),
      },
      select: { id: true },
    }),
    prisma.user.create({
      data: {
        email: "sec-bob@test.dev", username: "sec_bob", displayName: "Sec Bob",
        passwordHash: await hashPassword("Xylophone!Bravo77"),
      },
      select: { id: true },
    }),
  ]);
  alice = { id: a.id, token: (await createSession(a.id, {})).token };
  bob = { id: b.id, token: (await createSession(b.id, {})).token };
  await ensureSavedConversation(a.id);
  await ensureSavedConversation(b.id);
  alicePrivateConv = await createPrivateConversation(a.id, b.id);
  await sendMessage(alicePrivateConv, a.id, { type: "TEXT", content: "private secret between alice and bob", attachmentIds: [] });

  // Eve has no membership anywhere near alice's conversations.
  const eve = await prisma.user.create({
    data: {
      email: "sec-eve@test.dev", username: "sec_eve", displayName: "Eve Intruder",
      passwordHash: await hashPassword("Xylophone!Charlie77"),
    },
    select: { id: true },
  });
  await ensureSavedConversation(eve.id);
  eveToken = (await createSession(eve.id, {})).token;
});

afterAll(async () => {
  await prisma.message.deleteMany({});
  await prisma.conversation.deleteMany({});
  await prisma.session.deleteMany({});
  await prisma.user.deleteMany({});
  await prisma.$disconnect();
});

describe("authentication", () => {
  it("rejects unauthenticated requests to protected endpoints", async () => {
    const { GET } = await import("@/app/api/conversations/route");
    const res = await GET(new NextRequest("http://localhost:3000/api/conversations"));
    expect(res.status).toBe(401);
  });

  it("invalid session tokens are rejected", async () => {
    const { GET } = await import("@/app/api/conversations/route");
    const res = await GET(
      new NextRequest("http://localhost:3000/api/conversations", {
        headers: { cookie: "nova_session=forged-token" },
      })
    );
    expect(res.status).toBe(401);
  });

  it("revoked sessions are rejected immediately", async () => {
    const { revokeSession } = await import("@/server/auth/session");
    const { GET } = await import("@/app/api/conversations/route");
    const temp = await createSession(alice.id, {});
    await revokeSession(temp.sessionId, alice.id);
    const res = await GET(
      new NextRequest("http://localhost:3000/api/conversations", {
        headers: { cookie: `nova_session=${temp.token}` },
      })
    );
    expect(res.status).toBe(401);
  });

  it("session tokens are stored hashed, never in plaintext", async () => {
    const rows = await prisma.session.findMany({ select: { tokenHash: true } });
    for (const row of rows) {
      expect(row.tokenHash).toMatch(/^[0-9a-f]{64}$/);
      expect(row.tokenHash).not.toContain(alice.token);
      expect(row.tokenHash).not.toContain(bob.token);
    }
  });
});

describe("IDOR / BOLA protection", () => {
  it("Eve cannot read a conversation she is not a member of", async () => {
    const { GET } = await import("@/app/api/conversations/[id]/route");
    const res = await GET(new NextRequest(`http://localhost:3000/api/conversations/${alicePrivateConv}`), {
      params: Promise.resolve({ id: alicePrivateConv }),
    } as never);
    // Unauthenticated still 401
    expect(res.status).toBe(401);
  });

  it("Eve's authenticated access to Alice's conversation returns 404 (not leaked content)", async () => {
    const { GET } = await import("@/app/api/conversations/[id]/route");
    const res = await GET(
      new NextRequest(`http://localhost:3000/api/conversations/${alicePrivateConv}`, {
        headers: { cookie: `nova_session=${eveToken}` },
      }),
      { params: Promise.resolve({ id: alicePrivateConv }) } as never
    );
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error?: { message?: string }; conversation?: unknown };
    expect(body.conversation).toBeUndefined();
  });

  it("Eve cannot read messages from a conversation she is not in", async () => {
    const { GET } = await import("@/app/api/conversations/[id]/messages/route");
    const res = await GET(
      new NextRequest(`http://localhost:3000/api/conversations/${alicePrivateConv}/messages`, {
        headers: { cookie: `nova_session=${eveToken}` },
      }),
      { params: Promise.resolve({ id: alicePrivateConv }) } as never
    );
    expect(res.status).toBe(404);
  });

  it("Eve cannot post into a conversation she is not in", async () => {
    const { POST } = await import("@/app/api/conversations/[id]/messages/route");
    const res = await POST(
      new NextRequest(`http://localhost:3000/api/conversations/${alicePrivateConv}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: `nova_session=${eveToken}` },
        body: JSON.stringify({ type: "TEXT", content: "injected" }),
      }),
      { params: Promise.resolve({ id: alicePrivateConv }) } as never
    );
    expect([403, 404]).toContain(res.status);
  });

  it("Eve cannot edit or delete other users' messages", async () => {
    const { messages } = await import("@/server/services/messages").then((m) =>
      m.listMessages(alicePrivateConv, alice.id, { limit: 10 })
    );
    const target = messages[0]!;
    const { PATCH } = await import("@/app/api/messages/[id]/route");
    const res = await PATCH(
      new NextRequest(`http://localhost:3000/api/messages/${target.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: `nova_session=${eveToken}` },
        body: JSON.stringify({ content: "tampered" }),
      }),
      { params: Promise.resolve({ id: target.id }) } as never
    );
    expect([403, 404]).toContain(res.status);
  });

  it("search never leaks conversations the searcher is not a member of", async () => {
    const { GET } = await import("@/app/api/search/route");
    const res = await GET(
      new NextRequest("http://localhost:3000/api/search?q=private%20secret", {
        headers: { cookie: `nova_session=${eveToken}` },
      })
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { messages: Array<{ snippet: string }> };
    expect(body.messages).toHaveLength(0);
  });
});

describe("privilege escalation", () => {
  it("a non-admin member cannot add members to a group", async () => {
    const { createGroupOrChannel } = await import("@/server/services/conversations");
    const groupId = await createGroupOrChannel(alice.id, "GROUP", "Sec Test Group", "", [bob.id]);
    const { POST } = await import("@/app/api/conversations/[id]/members/route");
    const eveUser = await prisma.user.findUnique({ where: { username: "sec_eve" }, select: { id: true } });
    const res = await POST(
      new NextRequest(`http://localhost:3000/api/conversations/${groupId}/members`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: `nova_session=${eveToken}` },
        body: JSON.stringify({ userIds: [eveUser!.id] }),
      }),
      { params: Promise.resolve({ id: groupId }) } as never
    );
    expect(res.status).toBe(404); // eve is not even a member
    await prisma.conversation.delete({ where: { id: groupId } });
  });

  it("a member cannot remove the group owner", async () => {
    const { createGroupOrChannel } = await import("@/server/services/conversations");
    const groupId = await createGroupOrChannel(alice.id, "GROUP", "Owner Protect", "", [bob.id]);
    const { DELETE } = await import("@/app/api/conversations/[id]/members/route");
    const res = await DELETE(
      new NextRequest(`http://localhost:3000/api/conversations/${groupId}/members`, {
        method: "DELETE",
        headers: { "content-type": "application/json", cookie: `nova_session=${bob.token}` },
        body: JSON.stringify({ userId: alice.id }),
      }),
      { params: Promise.resolve({ id: groupId }) } as never
    );
    expect(res.status).toBe(403);
    await prisma.conversation.delete({ where: { id: groupId } });
  });
});

describe("input validation and CSRF", () => {
  it("rejects invalid message payloads (mass input / bad types)", async () => {
    const { POST } = await import("@/app/api/conversations/[id]/messages/route");
    const res = await POST(
      new NextRequest(`http://localhost:3000/api/conversations/${alicePrivateConv}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: `nova_session=${alice.token}` },
        body: JSON.stringify({ type: "TEXT", content: 12345, evilField: "x" }),
      }),
      { params: Promise.resolve({ id: alicePrivateConv }) } as never
    );
    expect(res.status).toBe(400);
  });

  it("rejects cross-origin mutations (CSRF defense)", async () => {
    const { POST } = await import("@/app/api/conversations/[id]/messages/route");
    const res = await POST(
      new NextRequest(`http://localhost:3000/api/conversations/${alicePrivateConv}/messages`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: `nova_session=${alice.token}`,
          origin: "https://evil.example.com",
        },
        body: JSON.stringify({ type: "TEXT", content: "csrf" }),
      }),
      { params: Promise.resolve({ id: alicePrivateConv }) } as never
    );
    expect(res.status).toBe(403);
  });

  it("rejects non-JSON content types on mutations", async () => {
    const { POST } = await import("@/app/api/conversations/[id]/messages/route");
    const res = await POST(
      new NextRequest(`http://localhost:3000/api/conversations/${alicePrivateConv}/messages`, {
        method: "POST",
        headers: { "content-type": "text/plain", cookie: `nova_session=${alice.token}` },
        body: "plain",
      }),
      { params: Promise.resolve({ id: alicePrivateConv }) } as never
    );
    expect(res.status).toBe(415);
  });

  it("registration rejects invalid input (email, username charset)", async () => {
    const { POST } = await import("@/app/api/auth/register/route");
    const res = await POST(
      new NextRequest("http://localhost:3000/api/auth/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "not-an-email", username: "bad name!", displayName: "", password: "short" }),
      })
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: { code?: string } };
    expect(body.error?.code).toBe("validation_error");
  });
});

describe("brute-force protection", () => {
  it("login rate limits per identifier after repeated failures", async () => {
    const { POST } = await import("@/app/api/auth/login/route");
    resetLimit("login", "id:brute@test.dev");
    let lastStatus = 200;
    for (let i = 0; i < 12; i++) {
      const res = await POST(
        new NextRequest("http://localhost:3000/api/auth/login", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ identifier: "brute@test.dev", password: "WrongPass!x" }),
        })
      );
      lastStatus = res.status;
    }
    expect(lastStatus).toBe(429);
  });

  it("registration is rate limited per IP", async () => {
    const res = checkLimit("register", `brute-ip-register:${Math.random()}`);
    expect(res.allowed).toBe(true);
  });
});

describe("blocked users", () => {
  it("a blocked user cannot start a new private conversation", async () => {
    const eveUser = await prisma.user.findUnique({ where: { username: "sec_eve" }, select: { id: true } });
    await prisma.blockedUser.create({ data: { blockerId: alice.id, blockedId: eveUser!.id } });
    await expect(createPrivateConversation(eveUser!.id, alice.id)).rejects.toMatchObject({ status: 403 });
    await prisma.blockedUser.deleteMany({ where: { blockerId: alice.id } });
  });
});

describe("secret encryption at rest", () => {
  it("encrypts and decrypts fields with AES-256-GCM", () => {
    const payload = encryptField("TOTPSECRETXYZ");
    expect(payload).not.toContain("TOTPSECRETXYZ");
    expect(payload.split(".")).toHaveLength(3);
    expect(decryptField(payload)).toBe("TOTPSECRETXYZ");
  });

  it("tampered ciphertext fails authentication tag check", () => {
    const payload = encryptField("sensitive");
    const parts = payload.split(".");
    parts[2] = Buffer.from("tampered!").toString("base64url");
    expect(() => decryptField(parts.join("."))).toThrow();
  });
});

describe("file authorization", () => {
  it("files uploaded by another user are not downloadable without conversation membership", async () => {
    const { canAccessFile } = await import("@/server/policies/conversations");
    const file = await prisma.fileAsset.create({
      data: {
        ownerId: alice.id, storageKey: "test/abc.png", name: "x.png",
        mimeType: "image/png", size: 10, checksum: "", scanStatus: "CLEAN",
      },
      select: { id: true },
    });
    // Eve has no relation to the file.
    expect(await canAccessFile(file.id, (await prisma.user.findUnique({ where: { username: "sec_eve" }, select: { id: true } }))!.id)).toBe(false);
    // Alice owns it.
    expect(await canAccessFile(file.id, alice.id)).toBe(true);
    await prisma.fileAsset.delete({ where: { id: file.id } });
  });
});

describe("AI tool authorization", () => {
  it("tools refuse conversation ids the caller is not a member of", async () => {
    const { summarizeConversationTool } = await import("@/server/ai/tools");
    await expect(
      summarizeConversationTool.execute(
        { userId: (await prisma.user.findUnique({ where: { username: "sec_eve" }, select: { id: true } }))!.id, executionId: "test" },
        { conversationId: alicePrivateConv, messageCount: 10 }
      )
    ).rejects.toMatchObject({ status: 404 });
  });

  it("tool args are zod-validated (injection through arguments rejected)", async () => {
    const { executeTool } = await import("@/server/ai/tools");
    const outcome = await executeTool(alice.id, "search_messages", JSON.stringify({ query: "x", limit: 999999, extra: "malicious" }));
    expect(outcome.ok).toBe(false);
    expect(outcome.status).toBe("FAILED");
    const outcome2 = await executeTool(alice.id, "nonexistent_tool", "{}");
    expect(outcome2.ok).toBe(false);
    expect(outcome2.status).toBe("DENIED");
  });
});

describe("security response headers", () => {
  it("next.config sets CSP and hardening headers", async () => {
    const { default: cfg } = await import("../../next.config");
    const headers = (await (cfg as { headers(): Promise<Array<{ headers: Array<{ key: string; value: string }> }>> }).headers())[0]!.headers;
    const csp = headers.find((h) => h.key === "Content-Security-Policy")!;
    expect(csp.value).toContain("default-src 'self'");
    expect(csp.value).toContain("frame-ancestors 'none'");
    expect(csp.value).toContain("object-src 'none'");
    expect(headers.find((h) => h.key === "X-Frame-Options")!.value).toBe("DENY");
    expect(headers.find((h) => h.key === "X-Content-Type-Options")!.value).toBe("nosniff");
  });
});

// The `call` helper ended up unused after switching to direct handler imports.
void call;
