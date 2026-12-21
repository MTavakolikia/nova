import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { hashPassword } from "@/server/auth/password";
import { createSession } from "@/server/auth/session";
import {
  sendMessage, listMessages, editMessage, deleteMessage, toggleReaction, pinMessage,
} from "@/server/services/messages";
import { createPrivateConversation, createGroupOrChannel, ensureSavedConversation } from "@/server/services/conversations";
import { searchMessages } from "@/server/services/messages";

let alice: { id: string };
let bob: { id: string };
let conversationId: string;

beforeAll(async () => {
  alice = await prisma.user.create({
    data: {
      email: "msg-alice@test.dev", username: "msg_alice", displayName: "Msg Alice",
      passwordHash: await hashPassword("Str0ngPass!Alpha"),
    },
    select: { id: true },
  });
  bob = await prisma.user.create({
    data: {
      email: "msg-bob@test.dev", username: "msg_bob", displayName: "Msg Bob",
      passwordHash: await hashPassword("Str0ngPass!Bravo"),
    },
    select: { id: true },
  });
  await ensureSavedConversation(alice.id);
  conversationId = await createPrivateConversation(alice.id, bob.id);
});

afterAll(async () => {
  await prisma.message.deleteMany({});
  await prisma.conversation.deleteMany({});
  await prisma.user.deleteMany({ where: { id: { in: [alice.id, bob.id] } } });
  await prisma.$disconnect();
});

describe("messaging service", () => {
  it("creates and reuses private conversations", async () => {
    const again = await createPrivateConversation(alice.id, bob.id);
    expect(again).toEqual(conversationId);
  });

  it("sends messages with monotonic seq and lists them in order", async () => {
    const m1 = await sendMessage(conversationId, alice.id, { type: "TEXT", content: "first", attachmentIds: [] });
    const m2 = await sendMessage(conversationId, bob.id, { type: "TEXT", content: "second", attachmentIds: [] });
    expect(m2.seq).toBe(m1.seq + 1);
    const { messages } = await listMessages(conversationId, alice.id, { limit: 10 });
    expect(messages.map((m) => m.content)).toEqual(["first", "second"]);
  });

  it("computes delivery/read state from receipts", async () => {
    const { messages } = await listMessages(conversationId, alice.id, { limit: 10 });
    expect(messages[0]!.state).toBe("sent");
    await prisma.messageReadReceipt.create({
      data: { messageId: messages[0]!.id, userId: bob.id },
    });
    const { messages: after } = await listMessages(conversationId, alice.id, { limit: 10 });
    expect(after[0]!.state).toBe("read");
  });

  it("edits only as the sender and records the edit", async () => {
    const { messages } = await listMessages(conversationId, alice.id, { limit: 10 });
    const target = messages[0]!;
    await expect(editMessage(target.id, bob.id, "hacked")).rejects.toMatchObject({ status: 403 });
    const edited = await editMessage(target.id, alice.id, "first (edited)");
    expect(edited.content).toBe("first (edited)");
    const edits = await prisma.messageEdit.findMany({ where: { messageId: target.id } });
    expect(edits).toHaveLength(1);
    expect(edits[0]!.prevContent).toBe("first");
  });

  it("toggles reactions idempotently", async () => {
    const { messages } = await listMessages(conversationId, alice.id, { limit: 10 });
    const target = messages[1]!;
    await toggleReaction(target.id, alice.id, "👍");
    await toggleReaction(target.id, alice.id, "👍"); // toggle off
    const reactions = await prisma.messageReaction.findMany({ where: { messageId: target.id } });
    expect(reactions).toHaveLength(0);
    await toggleReaction(target.id, alice.id, "❤️");
    expect((await prisma.messageReaction.findMany({ where: { messageId: target.id } }))).toHaveLength(1);
  });

  it("pins messages per permission rules", async () => {
    const { messages } = await listMessages(conversationId, alice.id, { limit: 10 });
    await pinMessage(messages[0]!.id, alice.id, true);
    const msg = await prisma.message.findUnique({ where: { id: messages[0]!.id } });
    expect(msg?.pinnedAt).not.toBeNull();
    await pinMessage(messages[0]!.id, alice.id, false);
  });

  it("deletes for everyone (soft delete)", async () => {
    const m = await sendMessage(conversationId, bob.id, { type: "TEXT", content: "to delete", attachmentIds: [] });
    await deleteMessage(m.id, bob.id, true);
    const msg = await prisma.message.findUnique({ where: { id: m.id } });
    expect(msg?.deletedAt).not.toBeNull();
    expect(msg?.deletedForAll).toBe(true);
  });

  it("paginates with cursor (before)", async () => {
    for (let i = 0; i < 5; i++) {
      await sendMessage(conversationId, alice.id, { type: "TEXT", content: `page-${i}`, attachmentIds: [] });
    }
    const full = await listMessages(conversationId, alice.id, { limit: 100 });
    const last = full.messages[full.messages.length - 1]!;
    const page = await listMessages(conversationId, alice.id, { before: last.seq, limit: 3 });
    expect(page.messages).toHaveLength(3);
    expect(page.hasMore).toBe(true);
    expect(page.messages.every((m) => m.seq < last.seq)).toBe(true);
  });

  it("search is scoped to the searcher's conversations", async () => {
    const eve = await prisma.user.create({
      data: {
        email: "msg-eve@test.dev", username: "msg_eve", displayName: "Eve",
        passwordHash: await hashPassword("Str0ngPass!Charlie"),
      },
      select: { id: true },
    });
    await ensureSavedConversation(eve.id);
    const results = await searchMessages(eve.id, "first (edited)");
    expect(results).toHaveLength(0);
    const resultsBob = await searchMessages(bob.id, "first (edited)");
    expect(resultsBob.length).toBeGreaterThan(0);
    await prisma.user.delete({ where: { id: eve.id } });
  });

  it("creates groups with the creator as owner", async () => {
    const groupId = await createGroupOrChannel(alice.id, "GROUP", "Test Group", "", [bob.id]);
    const members = await prisma.conversationMember.findMany({ where: { conversationId: groupId } });
    const owner = members.find((m) => m.userId === alice.id);
    const member = members.find((m) => m.userId === bob.id);
    expect(owner?.role).toBe("OWNER");
    expect(member?.role).toBe("MEMBER");
    await prisma.conversation.delete({ where: { id: groupId } });
  });
});

// Silence unused helper import in strict builds
void NextRequest;
