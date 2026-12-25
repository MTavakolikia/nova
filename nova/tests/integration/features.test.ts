import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { hashPassword } from "@/server/auth/password";
import { createSession } from "@/server/auth/session";
import { ensureSavedConversation, createPrivateConversation, createGroupOrChannel } from "@/server/services/conversations";
import { sendMessage } from "@/server/services/messages";
import * as foldersRoute from "@/app/api/folders/route";
import * as folderRoute from "@/app/api/folders/[id]/route";
import * as conversationRoute from "@/app/api/conversations/[id]/route";
import * as bulkRoute from "@/app/api/messages/bulk/route";
import * as uploadRoute from "@/app/api/files/upload/route";
import * as healthRoute from "@/app/api/health/route";
import * as liveRoute from "@/app/api/health/live/route";
import * as readyRoute from "@/app/api/health/ready/route";
import * as aiConversationsRoute from "@/app/api/ai/conversations/route";
import { deleteObject } from "@/server/storage";

let alice: { id: string; token: string };
let bob: { id: string; token: string };
let eve: { id: string; token: string };
let aliceBobConv: string;
let aliceGroup: string;

const createdUserIds: string[] = [];
const createdFileIds: string[] = [];
const createdStorageKeys: string[] = [];

function jsonRequest(
  path: string,
  opts: { method?: string; token?: string; body?: unknown } = {}
): NextRequest {
  const method = opts.method ?? "GET";
  const mutating = method !== "GET" && method !== "HEAD";
  return new NextRequest(`http://localhost:3000${path}`, {
    method,
    headers: {
      // The API wrapper requires an explicit JSON content type on mutations.
      ...(mutating || opts.body !== undefined ? { "content-type": "application/json" } : {}),
      ...(opts.token ? { cookie: `nova_session=${opts.token}` } : {}),
    },
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
}

function withId(id: string) {
  return { params: Promise.resolve({ id }) } as never;
}

async function makeUser(prefix: string) {
  const user = await prisma.user.create({
    data: {
      email: `${prefix}@feature.test`,
      username: prefix,
      displayName: `${prefix} User`,
      passwordHash: await hashPassword("Feat0reTest!Pass99"),
    },
    select: { id: true },
  });
  createdUserIds.push(user.id);
  await ensureSavedConversation(user.id);
  const token = (await createSession(user.id, {})).token;
  return { id: user.id, token };
}

beforeAll(async () => {
  alice = await makeUser("feat_alice");
  bob = await makeUser("feat_bob");
  eve = await makeUser("feat_eve");
  aliceBobConv = await createPrivateConversation(alice.id, bob.id);
  aliceGroup = await createGroupOrChannel(alice.id, "GROUP", "Feature Group", "", [bob.id]);
});

afterAll(async () => {
  for (const key of createdStorageKeys) {
    await deleteObject(key).catch(() => {});
  }
  await prisma.chatFolder.deleteMany({ where: { userId: { in: createdUserIds } } });
  await prisma.fileAsset.deleteMany({ where: { id: { in: createdFileIds } } });
  await prisma.message.deleteMany({ where: { conversationId: { in: [aliceBobConv, aliceGroup] } } });
  await prisma.conversation.deleteMany({ where: { id: { in: [aliceBobConv, aliceGroup] } } });
  await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
  await prisma.$disconnect();
});

describe("chat folders", () => {
  it("creates, lists, renames and enforces ownership + max 20 folders", async () => {
    expect((await foldersRoute.GET(jsonRequest("/api/folders"), {} as never)).status).toBe(401);

    const created = await foldersRoute.POST(
      jsonRequest("/api/folders", { method: "POST", token: alice.token, body: { name: "Work", emoji: "💼" } }),
      {} as never
    );
    expect(created.status).toBe(200);
    const folder = ((await created.json()) as { folder: { id: string; name: string; emoji: string } }).folder;
    expect(folder.name).toBe("Work");
    expect(folder.emoji).toBe("💼");

    // Bob cannot rename or delete Alice's folder.
    const bobPatch = await folderRoute.PATCH(
      jsonRequest(`/api/folders/${folder.id}`, { method: "PATCH", token: bob.token, body: { name: "Stolen" } }),
      withId(folder.id)
    );
    expect(bobPatch.status).toBe(404);
    const bobDelete = await folderRoute.DELETE(
      jsonRequest(`/api/folders/${folder.id}`, { method: "DELETE", token: bob.token }),
      withId(folder.id)
    );
    expect(bobDelete.status).toBe(404);

    // Owner can rename.
    const patch = await folderRoute.PATCH(
      jsonRequest(`/api/folders/${folder.id}`, { method: "PATCH", token: alice.token, body: { name: "Work & Projects" } }),
      withId(folder.id)
    );
    expect(patch.status).toBe(200);
    expect(((await patch.json()) as { folder: { name: string } }).folder.name).toBe("Work & Projects");

    // Empty/oversized names are rejected by schema validation.
    const bad = await foldersRoute.POST(
      jsonRequest("/api/folders", { method: "POST", token: alice.token, body: { name: "   " } }),
      {} as never
    );
    expect(bad.status).toBe(400);

    // Move Alice's private conversation into the folder.
    const assign = await conversationRoute.PUT(
      jsonRequest(`/api/conversations/${aliceBobConv}`, { method: "PUT", token: alice.token, body: { folderId: folder.id } }),
      withId(aliceBobConv)
    );
    expect(assign.status).toBe(200);
    let member = await prisma.conversationMember.findFirstOrThrow({
      where: { conversationId: aliceBobConv, userId: alice.id },
    });
    expect(member.folderId).toBe(folder.id);

    // Bob cannot place his membership into Alice's folder.
    const stolenAssign = await conversationRoute.PUT(
      jsonRequest(`/api/conversations/${aliceBobConv}`, { method: "PUT", token: bob.token, body: { folderId: folder.id } }),
      withId(aliceBobConv)
    );
    expect(stolenAssign.status).toBe(400);

    // Deleting the folder clears the membership reference.
    const del = await folderRoute.DELETE(
      jsonRequest(`/api/folders/${folder.id}`, { method: "DELETE", token: alice.token }),
      withId(folder.id)
    );
    expect(del.status).toBe(200);
    member = await prisma.conversationMember.findFirstOrThrow({
      where: { conversationId: aliceBobConv, userId: alice.id },
    });
    expect(member.folderId).toBeNull();

    // Max 20 folders per user.
    await prisma.chatFolder.createMany({
      data: Array.from({ length: 20 }, (_, i) => ({
        userId: bob.id,
        name: `Folder ${i + 1}`,
        emoji: "📁",
        orderIdx: i,
      })),
    });
    const overLimit = await foldersRoute.POST(
      jsonRequest("/api/folders", { method: "POST", token: bob.token, body: { name: "One too many" } }),
      {} as never
    );
    expect(overLimit.status).toBe(409);
  });
});

describe("bulk message actions", () => {
  it("deletes authorized messages and reports unauthorized ids as failed", async () => {
    const mine = await sendMessage(aliceGroup, alice.id, { type: "TEXT", content: "bulk-mine", attachmentIds: [] });
    // A message in a conversation Alice is not a member of must be refused.
    const privateBobEve = await createPrivateConversation(bob.id, eve.id);
    const hidden = await sendMessage(privateBobEve, bob.id, { type: "TEXT", content: "bulk-hidden", attachmentIds: [] });

    const res = await bulkRoute.POST(
      jsonRequest("/api/messages/bulk", {
        method: "POST",
        token: alice.token,
        body: { action: "delete", messageIds: [mine.id, hidden.id] },
      }),
      {} as never
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as { deleted: number; failed: string[] };
    expect(data.deleted).toBe(1);
    expect(data.failed).toEqual([hidden.id]);

    const mineRow = await prisma.message.findUniqueOrThrow({ where: { id: mine.id } });
    const hiddenRow = await prisma.message.findUniqueOrThrow({ where: { id: hidden.id } });
    expect(mineRow.deletedAt).not.toBeNull();
    expect(hiddenRow.deletedAt).toBeNull();
    await prisma.message.deleteMany({ where: { conversationId: privateBobEve } });
    await prisma.conversation.delete({ where: { id: privateBobEve } });
  });

  it("forwards only messages the caller can access and rejects oversized batches", async () => {
    const secretConv = await createPrivateConversation(bob.id, eve.id);
    const bobSecret = await sendMessage(secretConv, bob.id, { type: "TEXT", content: "bob-secret", attachmentIds: [] });
    const open = await sendMessage(aliceGroup, bob.id, { type: "TEXT", content: "forward-me", attachmentIds: [] });

    const res = await bulkRoute.POST(
      jsonRequest("/api/messages/bulk", {
        method: "POST",
        token: alice.token,
        body: { action: "forward", messageIds: [open.id, bobSecret.id], targetConversationIds: [aliceBobConv] },
      }),
      {} as never
    );
    // Bob's private message with Eve must not leak into Alice's conversation.
    expect(res.status).toBeGreaterThanOrEqual(400);
    const leaked = await prisma.message.count({
      where: { conversationId: aliceBobConv, content: "bob-secret" },
    });
    expect(leaked).toBe(0);

    const ok = await bulkRoute.POST(
      jsonRequest("/api/messages/bulk", {
        method: "POST",
        token: alice.token,
        body: { action: "forward", messageIds: [open.id], targetConversationIds: [aliceBobConv] },
      }),
      {} as never
    );
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { forwarded: number }).forwarded).toBe(1);

    const tooMany = await bulkRoute.POST(
      jsonRequest("/api/messages/bulk", {
        method: "POST",
        token: alice.token,
        body: { action: "delete", messageIds: Array.from({ length: 51 }, () => open.id) },
      }),
      {} as never
    );
    expect(tooMany.status).toBe(400);

    // Simulate a unique constraint free cleanup: remove forwarded copies.
    await prisma.message.deleteMany({ where: { conversationId: aliceBobConv, content: "forward-me" } });
    await prisma.message.deleteMany({ where: { conversationId: secretConv } });
    await prisma.conversation.delete({ where: { id: secretConv } });
  });
});

describe("health and readiness endpoints", () => {
  it("returns liveness, readiness and detailed health without caching", async () => {
    const live = await liveRoute.GET();
    expect(live.status).toBe(200);
    expect(live.headers.get("cache-control")).toBe("no-store");
    expect(((await live.json()) as { status: string }).status).toBe("live");

    const ready = await readyRoute.GET();
    expect(ready.status).toBe(200);
    expect(((await ready.json()) as { status: string }).status).toBe("ready");

    const health = await healthRoute.GET();
    expect(health.status).toBe(200);
    const body = (await health.json()) as { status: string; checks: { database: string }; uptimeSec: number };
    expect(body.status).toBe("ok");
    expect(body.checks.database).toBe("ok");
    expect(typeof body.uptimeSec).toBe("number");
  });
});

describe("AI conversation history listing", () => {
  it("returns newest conversations first with each conversation's latest message", async () => {
    const longContent = "long-latest-" + "x".repeat(140);
    const older = await prisma.aIConversation.create({
      data: {
        userId: alice.id,
        title: "Older AI thread",
        updatedAt: new Date("2026-01-01T10:00:00.000Z"),
      },
    });
    await prisma.aIMessage.createMany({
      data: [
        {
          conversationId: older.id,
          role: "assistant",
          content: "previously latest",
          createdAt: new Date("2026-01-01T10:01:00.000Z"),
        },
        {
          conversationId: older.id,
          role: "assistant",
          content: longContent,
          createdAt: new Date("2026-01-03T10:01:00.000Z"),
        },
      ],
    });
    const empty = await prisma.aIConversation.create({
      data: {
        userId: alice.id,
        title: "Empty AI thread",
        updatedAt: new Date("2026-01-02T10:00:00.000Z"),
      },
    });
    const newest = await prisma.aIConversation.create({
      data: {
        userId: alice.id,
        title: "Newest AI thread",
        updatedAt: new Date("2026-01-04T10:00:00.000Z"),
      },
    });
    await prisma.aIMessage.create({
      data: {
        conversationId: newest.id,
        role: "assistant",
        content: "newest message",
        createdAt: new Date("2026-01-04T10:05:00.000Z"),
      },
    });
    await prisma.aIConversation.create({
      data: {
        userId: alice.id,
        title: "Deleted AI thread",
        updatedAt: new Date("2026-01-06T10:00:00.000Z"),
        deletedAt: new Date("2026-01-06T11:00:00.000Z"),
      },
    });
    await prisma.aIConversation.create({
      data: {
        userId: eve.id,
        title: "Someone else's AI thread",
        updatedAt: new Date("2026-01-05T10:00:00.000Z"),
      },
    });

    const res = await aiConversationsRoute.GET(
      jsonRequest("/api/ai/conversations", { token: alice.token }),
      {} as never
    );
    expect(res.status).toBe(200);
    const { conversations } = (await res.json()) as {
      conversations: Array<{ id: string; title: string; lastMessage: string | null }>;
    };
    expect(conversations.map((c) => c.id)).toEqual([newest.id, empty.id, older.id]);
    expect(conversations.map((c) => c.title)).toEqual([
      "Newest AI thread",
      "Empty AI thread",
      "Older AI thread",
    ]);
    expect(conversations[0]?.lastMessage).toBe("newest message");
    expect(conversations[1]?.lastMessage).toBeNull();
    expect(conversations[2]?.lastMessage).toBe(longContent.slice(0, 120));
  });
});

describe("upload MIME hardening", () => {
  it("derives the stored MIME type from the validated extension, ignoring File.type", async () => {
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      "base64"
    );
    const name = `feature-${Date.now()}-upload.png`;
    const form = new FormData();
    // Client lies about the MIME type; the server must ignore it.
    form.append("file", new File([png], name, { type: "text/html" }), name);
    const req = new NextRequest("http://localhost:3000/api/files/upload", {
      method: "POST",
      headers: { cookie: `nova_session=${alice.token}` },
      body: form,
    });
    const res = await uploadRoute.POST(req, {} as never);
    expect(res.status).toBe(200);
    const { file } = (await res.json()) as {
      file: { id: string; mimeType: string; name: string };
    };
    expect(file.name).toBe(name);
    expect(file.mimeType).toBe("image/png");
    createdFileIds.push(file.id);
    const asset = await prisma.fileAsset.findUniqueOrThrow({ where: { id: file.id } });
    createdStorageKeys.push(asset.storageKey);
  });
});
