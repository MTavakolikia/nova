import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { hashPassword } from "@/server/auth/password";
import {
  sendMessage, listMessages, editMessage, deleteMessage,
  votePoll, closePoll, toggleChecklistItem,
} from "@/server/services/messages";
import { createPrivateConversation, ensureSavedConversation } from "@/server/services/conversations";

let alice: { id: string };
let bob: { id: string };
let carol: { id: string };
let conversationId: string;

const base = { attachmentIds: [] as string[] };

beforeAll(async () => {
  alice = await prisma.user.create({
    data: {
      email: "structured-alice@test.dev", username: "structured_alice", displayName: "Structured Alice",
      passwordHash: await hashPassword("Str0ngPass!Alpha"),
    },
    select: { id: true },
  });
  bob = await prisma.user.create({
    data: {
      email: "structured-bob@test.dev", username: "structured_bob", displayName: "Structured Bob",
      passwordHash: await hashPassword("Str0ngPass!Bravo"),
    },
    select: { id: true },
  });
  carol = await prisma.user.create({
    data: {
      email: "structured-carol@test.dev", username: "structured_carol", displayName: "Structured Carol",
      passwordHash: await hashPassword("Str0ngPass!Carol"),
    },
    select: { id: true },
  });
  await ensureSavedConversation(alice.id);
  conversationId = await createPrivateConversation(alice.id, bob.id);
});

afterAll(async () => {
  await prisma.message.deleteMany({});
  await prisma.conversation.deleteMany({});
  await prisma.user.deleteMany({ where: { id: { in: [alice.id, bob.id, carol.id] } } });
  await prisma.$disconnect();
});

describe("rich text persistence", () => {
  it("parses formatting server-side and returns safe entities", async () => {
    const msg = await sendMessage(conversationId, alice.id, {
      ...base, type: "TEXT", content: "Hi **bold** [site](https://nova.example) [x](javascript:alert(1))",
    });
    expect(msg.content).toBe("Hi bold site [x](javascript:alert(1))");
    expect(msg.entities).toEqual([
      { type: "bold", offset: 3, length: 4 },
      { type: "link", offset: 8, length: 4, url: "https://nova.example/" },
    ]);
    const reloaded = await listMessages(conversationId, bob.id, { limit: 50 });
    const found = reloaded.messages.find((m) => m.id === msg.id)!;
    expect(found.entities).toEqual(msg.entities);
    expect(JSON.stringify(found.entities)).not.toContain("javascript:");
  });

  it("re-parses entities on edit and keeps edit history", async () => {
    const msg = await sendMessage(conversationId, alice.id, { ...base, type: "TEXT", content: "plain" });
    const edited = await editMessage(msg.id, alice.id, "now *italic* and `code`");
    expect(edited.content).toBe("now italic and code");
    expect(edited.entities).toEqual([
      { type: "italic", offset: 4, length: 6 },
      { type: "code", offset: 15, length: 4 },
    ]);
    const history = await prisma.messageEdit.findMany({ where: { messageId: msg.id } });
    expect(history).toHaveLength(1);
    expect(history[0]!.newContent).toBe("now italic and code");
  });
});

describe("polls and quizzes", () => {
  it("creates a poll, toggles votes and returns viewer-specific myVotes", async () => {
    const msg = await sendMessage(conversationId, alice.id, {
      ...base, type: "POLL", content: "",
      poll: { question: "Lunch?", options: ["Pizza", "Sushi"], anonymous: true, allowMultiple: false, quiz: false },
    });
    expect(msg.poll).not.toBeNull();
    expect(msg.poll!.options.map((o) => o.text)).toEqual(["Pizza", "Sushi"]);
    const [first, second] = msg.poll!.options;

    const voted = await votePoll(msg.id, first!.id, bob.id);
    expect(voted.totalVotes).toBe(1);
    expect(voted.myVotes).toEqual([first!.id]);
    expect(voted.options[0]!.votes).toBe(1);

    // Single-choice: switching replaces the previous vote.
    const switched = await votePoll(msg.id, second!.id, bob.id);
    expect(switched.totalVotes).toBe(1);
    expect(switched.myVotes).toEqual([second!.id]);
    expect(switched.options.map((o) => o.votes)).toEqual([0, 1]);

    // Toggling the selected option removes the vote.
    const unvoted = await votePoll(msg.id, second!.id, bob.id);
    expect(unvoted.totalVotes).toBe(0);
    expect(unvoted.myVotes).toEqual([]);

    // Viewer-specific state in listMessages; Alice sees no myVotes, Bob does.
    await votePoll(msg.id, first!.id, bob.id);
    await votePoll(msg.id, first!.id, alice.id);
    const forBob = (await listMessages(conversationId, bob.id, { limit: 100 })).messages.find((m) => m.id === msg.id)!;
    const forAlice = (await listMessages(conversationId, alice.id, { limit: 100 })).messages.find((m) => m.id === msg.id)!;
    expect(forBob.poll!.myVotes).toEqual([first!.id]);
    expect(forAlice.poll!.myVotes).toEqual([first!.id]);
    expect(forBob.poll!.totalVotes).toBe(2);
  });

  it("supports multiple answers and rejects foreign options", async () => {
    const msg = await sendMessage(conversationId, alice.id, {
      ...base, type: "POLL", content: "",
      poll: { question: "Days?", options: ["Mon", "Tue", "Wed"], anonymous: false, allowMultiple: true, quiz: false },
    });
    const [a, b] = msg.poll!.options;
    await votePoll(msg.id, a!.id, bob.id);
    const both = await votePoll(msg.id, b!.id, bob.id);
    expect(both.myVotes.sort()).toEqual([a!.id, b!.id].sort());
    expect(both.totalVotes).toBe(1);
    await expect(votePoll(msg.id, "clnotanoption0000000000000", bob.id)).rejects.toMatchObject({ status: 400 });

    // Non-members cannot see the conversation, so membership checks return 404.
    await expect(votePoll(msg.id, a!.id, carol.id)).rejects.toMatchObject({ status: 404 });
  });

  it("keeps quiz answers hidden until answered, then locks and reveals", async () => {
    const msg = await sendMessage(conversationId, alice.id, {
      ...base, type: "QUIZ", content: "",
      poll: { question: "2+2?", options: ["3", "4", "5"], anonymous: true, allowMultiple: false, quiz: true, correctIndex: 1 },
    });
    const options = msg.poll!.options;
    expect(options.every((o) => o.isCorrect === undefined)).toBe(true);
    expect(msg.poll!.kind).toBe("QUIZ");

    const answered = await votePoll(msg.id, options[1]!.id, bob.id);
    expect(answered.options.find((o) => o.id === options[1]!.id)!.isCorrect).toBe(true);
    expect(answered.options.filter((o) => o.isCorrect).length).toBe(1);
    expect(answered.myVotes).toEqual([options[1]!.id]);

    await expect(votePoll(msg.id, options[0]!.id, bob.id)).rejects.toMatchObject({ status: 409 });

    const forAlice = (await listMessages(conversationId, alice.id, { limit: 100 })).messages.find((m) => m.id === msg.id)!;
    expect(forAlice.poll!.options.every((o) => o.isCorrect === undefined)).toBe(true);
  });

  it("closes polls with author/admin authorization and blocks later votes", async () => {
    const msg = await sendMessage(conversationId, alice.id, {
      ...base, type: "POLL", content: "",
      poll: { question: "Close me", options: ["Yes", "No"], anonymous: true, allowMultiple: false, quiz: false },
    });
    await expect(closePoll(msg.id, bob.id)).rejects.toMatchObject({ status: 403 });
    const closed = await closePoll(msg.id, alice.id);
    expect(closed.closed).toBe(true);
    await expect(votePoll(msg.id, msg.poll!.options[0]!.id, bob.id)).rejects.toMatchObject({ status: 409 });
  });

  it("rejects mismatched or incomplete structured payloads", async () => {
    await expect(sendMessage(conversationId, alice.id, { ...base, type: "POLL", content: "" })).rejects.toMatchObject({ status: 400 });
    await expect(
      sendMessage(conversationId, alice.id, {
        ...base, type: "POLL", content: "",
        poll: { question: "q", options: ["a", "b"], anonymous: true, allowMultiple: false, quiz: true, correctIndex: 0 },
      })
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      sendMessage(conversationId, alice.id, {
        ...base, type: "TEXT", content: "hi",
        poll: { question: "q", options: ["a", "b"], anonymous: true, allowMultiple: false, quiz: false },
      })
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe("checklists", () => {
  it("creates shared checklists and toggles items for members only", async () => {
    const msg = await sendMessage(conversationId, alice.id, {
      ...base, type: "CHECKLIST", content: "",
      checklist: { title: "Launch", items: ["Write docs", "Deploy"] },
    });
    expect(msg.checklist!.title).toBe("Launch");
    expect(msg.checklist!.items.map((i) => i.text)).toEqual(["Write docs", "Deploy"]);
    const [first, second] = msg.checklist!.items;

    const toggled = await toggleChecklistItem(msg.id, first!.id, bob.id);
    expect(toggled.items.find((i) => i.id === first!.id)).toMatchObject({ done: true, doneById: bob.id });
    expect(toggled.items.find((i) => i.id === first!.id)!.doneAt).not.toBeNull();

    const untoggled = await toggleChecklistItem(msg.id, first!.id, bob.id, false);
    expect(untoggled.items.find((i) => i.id === first!.id)).toMatchObject({ done: false, doneById: null, doneAt: null });

    await toggleChecklistItem(msg.id, second!.id, alice.id, true);
    const reloaded = (await listMessages(conversationId, bob.id, { limit: 100 })).messages.find((m) => m.id === msg.id)!;
    expect(reloaded.checklist!.items.find((i) => i.id === second!.id)!.done).toBe(true);

    await expect(toggleChecklistItem(msg.id, second!.id, carol.id, false)).rejects.toMatchObject({ status: 404 });
    await expect(toggleChecklistItem(msg.id, "clnotanitem000000000000000", bob.id)).rejects.toMatchObject({ status: 404 });
    await expect(toggleChecklistItem(msg.id, second!.id, bob.id, false)).resolves.toBeTruthy();
  });

  it("requires a checklist definition", async () => {
    await expect(
      sendMessage(conversationId, alice.id, { ...base, type: "CHECKLIST", content: "" })
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe("structured message deletion", () => {
  it("hides structured content after delete-for-all", async () => {
    const msg = await sendMessage(conversationId, alice.id, {
      ...base, type: "POLL", content: "",
      poll: { question: "Delete?", options: ["a", "b"], anonymous: true, allowMultiple: false, quiz: false },
    });
    await deleteMessage(msg.id, alice.id, true);
    const reloaded = (await listMessages(conversationId, bob.id, { limit: 100 })).messages.find((m) => m.id === msg.id)!;
    expect(reloaded.poll).toBeNull();
    expect(reloaded.checklist).toBeNull();
    expect(reloaded.content).toBe("");
    expect(reloaded.type).toBe("SYSTEM");
  });
});
