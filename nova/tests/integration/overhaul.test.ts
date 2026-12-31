import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { hashPassword } from "@/server/auth/password";
import { createSession } from "@/server/auth/session";
import { createPrivateConversation, ensureSavedConversation } from "@/server/services/conversations";
import { listMessages, sendMessage } from "@/server/services/messages";
import * as contactsRoute from "@/app/api/contacts/route";
import * as scheduledListRoute from "@/app/api/messages/scheduled/route";
import * as scheduledItemRoute from "@/app/api/messages/scheduled/[id]/route";
import * as adminMessageRoute from "@/app/api/admin/users/[id]/messages/route";
import * as adminUsersRoute from "@/app/api/admin/users/route";

function request(path: string, opts: { method?: string; token?: string; body?: unknown; ip?: string } = {}) {
  const method = opts.method ?? "GET";
  const mutating = method !== "GET" && method !== "HEAD";
  return new NextRequest(`http://localhost:3000${path}`, {
    method,
    headers: {
      ...(opts.body !== undefined || mutating ? { "content-type": "application/json" } : {}),
      ...(opts.token ? { cookie: `nova_session=${opts.token}` } : {}),
      ...(opts.ip ? { "x-forwarded-for": opts.ip } : {}),
    },
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
}

async function json<T = Record<string, unknown>>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

function withId(id: string) {
  return { params: Promise.resolve({ id }) } as never;
}

let admin: { id: string; token: string };
let alice: { id: string; token: string; username: string };
let bob: { id: string; token: string; username: string };
let conversationId: string;

beforeAll(async () => {
  const passwordHash = await hashPassword("Str0ngPass!Overhaul1");
  const [adminUser, aliceUser, bobUser] = await Promise.all([
    prisma.user.create({
      data: {
        email: "overhaul-admin@nova.test",
        username: "overhaul_admin",
        displayName: "Overhaul Admin",
        role: "SUPER_ADMIN",
        emailVerified: new Date(),
        passwordHash,
      },
      select: { id: true },
    }),
    prisma.user.create({
      data: {
        email: "overhaul-alice@test.dev",
        username: "overhaul_alice",
        displayName: "Overhaul Alice",
        passwordHash,
      },
      select: { id: true, username: true },
    }),
    prisma.user.create({
      data: {
        email: "overhaul-bob@test.dev",
        username: "overhaul_bob",
        displayName: "Overhaul Bob",
        passwordHash,
      },
      select: { id: true, username: true },
    }),
  ]);
  admin = { id: adminUser.id, token: (await createSession(adminUser.id, { deviceName: "test" })).token };
  alice = {
    id: aliceUser.id,
    username: aliceUser.username,
    token: (await createSession(aliceUser.id, { deviceName: "test" })).token,
  };
  bob = {
    id: bobUser.id,
    username: bobUser.username,
    token: (await createSession(bobUser.id, { deviceName: "test" })).token,
  };
  await ensureSavedConversation(alice.id);
  conversationId = await createPrivateConversation(alice.id, bob.id);
});

afterAll(async () => {
  const ids = [admin.id, alice.id, bob.id];
  await prisma.message.deleteMany({ where: { senderId: { in: ids } } });
  await prisma.notification.deleteMany({ where: { userId: { in: ids } } });
  await prisma.pushSubscription.deleteMany({ where: { userId: { in: ids } } });
  await prisma.auditLog.deleteMany({ where: { userId: { in: ids } } });
  await prisma.contact.deleteMany({ where: { ownerId: { in: ids } } });
  await prisma.blockedUser.deleteMany({ where: { blockerId: { in: ids } } });
  await prisma.conversation.deleteMany({});
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
  await prisma.$disconnect();
});

describe("contacts API overhaul", () => {
  it("adds a contact by username with local first/last names and rejects duplicates", async () => {
    const add = await contactsRoute.POST(
      request("/api/contacts", {
        method: "POST",
        token: alice.token,
        ip: "10.10.0.1",
        body: { action: "add", username: `@${bob.username}`, firstName: "Bobby", lastName: "Tables" },
      })
    );
    expect(add.status).toBe(200);
    expect(await json(add)).toMatchObject({ ok: true });

    const duplicate = await contactsRoute.POST(
      request("/api/contacts", {
        method: "POST",
        token: alice.token,
        ip: "10.10.0.2",
        body: { action: "add", username: bob.username },
      })
    );
    expect(duplicate.status).toBe(409);

    const self = await contactsRoute.POST(
      request("/api/contacts", {
        method: "POST",
        token: alice.token,
        ip: "10.10.0.3",
        body: { action: "add", username: alice.username },
      })
    );
    expect(self.status).toBe(400);

    const missing = await contactsRoute.POST(
      request("/api/contacts", {
        method: "POST",
        token: alice.token,
        ip: "10.10.0.4",
        body: { action: "add", username: "definitely_missing_user" },
      })
    );
    expect(missing.status).toBe(404);

    const list = await contactsRoute.GET(request("/api/contacts", { token: alice.token, ip: "10.10.0.5" }));
    const body = await json<{
      contacts: Array<{ firstName: string | null; lastName: string | null; user: { id: string } }>;
    }>(list);
    const row = body.contacts.find((c) => c.user.id === bob.id);
    expect(row?.firstName).toBe("Bobby");
    expect(row?.lastName).toBe("Tables");
  });

  it("updates local names, blocks/unblocks and removes", async () => {
    const update = await contactsRoute.POST(
      request("/api/contacts", {
        method: "POST",
        token: alice.token,
        ip: "10.10.1.1",
        body: { action: "update", userId: bob.id, firstName: "Robert", lastName: "" },
      })
    );
    expect(update.status).toBe(200);
    const stored = await prisma.contact.findUniqueOrThrow({
      where: { ownerId_contactId: { ownerId: alice.id, contactId: bob.id } },
    });
    expect(stored.firstName).toBe("Robert");
    expect(stored.lastName).toBeNull();
    expect(stored.alias).toBe("Robert");

    const block = await contactsRoute.POST(
      request("/api/contacts", {
        method: "POST",
        token: alice.token,
        ip: "10.10.1.2",
        body: { action: "block", userId: bob.id, reason: "test" },
      })
    );
    expect(block.status).toBe(200);
    let list = await json<{ blocked: Array<{ id: string }> }>(
      await contactsRoute.GET(request("/api/contacts", { token: alice.token, ip: "10.10.1.3" }))
    );
    expect(list.blocked.some((b) => b.id === bob.id)).toBe(true);

    const unblock = await contactsRoute.POST(
      request("/api/contacts", {
        method: "POST",
        token: alice.token,
        ip: "10.10.1.4",
        body: { action: "unblock", userId: bob.id },
      })
    );
    expect(unblock.status).toBe(200);

    const remove = await contactsRoute.POST(
      request("/api/contacts", {
        method: "POST",
        token: alice.token,
        ip: "10.10.1.5",
        body: { action: "remove", userId: bob.id },
      })
    );
    expect(remove.status).toBe(200);
    list = await json<{ blocked: Array<{ id: string }> }>(
      await contactsRoute.GET(request("/api/contacts", { token: alice.token, ip: "10.10.1.6" }))
    );
    const after = await prisma.contact.count({ where: { ownerId: alice.id, contactId: bob.id } });
    expect(after).toBe(0);
  });
});

describe("scheduled message APIs", () => {
  it("lists, edits, reschedules, cancels and sends own pending messages only", async () => {
    const future = new Date(Date.now() + 60 * 60 * 1000);
    const scheduled = await sendMessage(conversationId, alice.id, {
      type: "TEXT",
      content: "later",
      attachmentIds: [],
      scheduledFor: future,
    });
    expect(scheduled.scheduledFor).toBeTruthy();
    // Not visible in normal history until published.
    const history = await listMessages(conversationId, bob.id, { limit: 50 });
    expect(history.messages.some((m) => m.id === scheduled.id)).toBe(false);

    const list = await scheduledListRoute.GET(
      request("/api/messages/scheduled", { token: alice.token, ip: "10.11.0.1" })
    );
    expect(list.status).toBe(200);
    const listed = await json<{ messages: Array<{ id: string; content: string }> }>(list);
    expect(listed.messages.some((m) => m.id === scheduled.id)).toBe(true);

    // Another user cannot list or mutate it.
    const bobList = await json<{ messages: Array<{ id: string }> }>(
      await scheduledListRoute.GET(request("/api/messages/scheduled", { token: bob.token, ip: "10.11.0.2" }))
    );
    expect(bobList.messages.some((m) => m.id === scheduled.id)).toBe(false);
    const bobPatch = await scheduledItemRoute.PATCH(
      request(`/api/messages/scheduled/${scheduled.id}`, {
        method: "PATCH",
        token: bob.token,
        ip: "10.11.0.3",
        body: { content: "hijack" },
      }),
      withId(scheduled.id)
    );
    expect(bobPatch.status).toBe(404);

    // Past dates are rejected.
    const past = await scheduledItemRoute.PATCH(
      request(`/api/messages/scheduled/${scheduled.id}`, {
        method: "PATCH",
        token: alice.token,
        ip: "10.11.0.4",
        body: { scheduledFor: new Date(Date.now() - 60_000).toISOString() },
      }),
      withId(scheduled.id)
    );
    expect(past.status).toBe(400);

    const rescheduledFor = new Date(Date.now() + 2 * 60 * 60 * 1000);
    const patch = await scheduledItemRoute.PATCH(
      request(`/api/messages/scheduled/${scheduled.id}`, {
        method: "PATCH",
        token: alice.token,
        ip: "10.11.0.5",
        body: { content: "later edited", scheduledFor: rescheduledFor.toISOString(), silent: true },
      }),
      withId(scheduled.id)
    );
    expect(patch.status).toBe(200);
    const patched = await json<{ message: { content: string; scheduledFor: string; silent: boolean } }>(patch);
    expect(patched.message.content).toBe("later edited");
    expect(patched.message.silent).toBe(true);
    expect(new Date(patched.message.scheduledFor).getTime()).toBe(rescheduledFor.getTime());

    // Send now publishes it into normal history and notifications.
    const sendNow = await scheduledItemRoute.POST(
      request(`/api/messages/scheduled/${scheduled.id}`, {
        method: "POST",
        token: alice.token,
        ip: "10.11.0.6",
        body: { action: "send_now" },
      }),
      withId(scheduled.id)
    );
    expect(sendNow.status).toBe(200);
    const historyAfter = await listMessages(conversationId, bob.id, { limit: 50 });
    const published = historyAfter.messages.find((m) => m.id === scheduled.id);
    expect(published?.content).toBe("later edited");
    expect(published?.scheduledFor).toBeNull();

    // Cannot send or cancel it again.
    const again = await scheduledItemRoute.POST(
      request(`/api/messages/scheduled/${scheduled.id}`, {
        method: "POST",
        token: alice.token,
        ip: "10.11.0.7",
        body: { action: "send_now" },
      }),
      withId(scheduled.id)
    );
    expect(again.status).toBe(404);

    const second = await sendMessage(conversationId, alice.id, {
      type: "TEXT",
      content: "cancel me",
      attachmentIds: [],
      scheduledFor: new Date(Date.now() + 90 * 60 * 1000),
    });
    const cancel = await scheduledItemRoute.DELETE(
      request(`/api/messages/scheduled/${second.id}`, {
        method: "DELETE",
        token: alice.token,
        ip: "10.11.0.8",
      }),
      withId(second.id)
    );
    expect(cancel.status).toBe(200);
    const listAfter = await json<{ messages: Array<{ id: string }> }>(
      await scheduledListRoute.GET(
        request("/api/messages/scheduled", { token: alice.token, ip: "10.11.0.9" })
      )
    );
    expect(listAfter.messages.some((m) => m.id === second.id)).toBe(false);
  });
});

describe("admin direct messaging API", () => {
  it("requires a super admin session", async () => {
    const res = await adminMessageRoute.POST(
      request(`/api/admin/users/${bob.id}/messages`, {
        method: "POST",
        token: alice.token,
        ip: "10.12.0.1",
        body: { content: "not allowed" },
      }),
      withId(bob.id)
    );
    expect(res.status).toBe(403);
  });

  it("validates content, target existence and self-sending", async () => {
    const empty = await adminMessageRoute.POST(
      request(`/api/admin/users/${bob.id}/messages`, {
        method: "POST",
        token: admin.token,
        ip: "10.12.1.1",
        body: { content: "   " },
      }),
      withId(bob.id)
    );
    expect(empty.status).toBe(400);
    const missing = await adminMessageRoute.POST(
      request(`/api/admin/users/nonexistent/messages`, {
        method: "POST",
        token: admin.token,
        ip: "10.12.1.2",
        body: { content: "hello" },
      }),
      withId("nonexistent")
    );
    expect(missing.status).toBe(404);
    const self = await adminMessageRoute.POST(
      request(`/api/admin/users/${admin.id}/messages`, {
        method: "POST",
        token: admin.token,
        ip: "10.12.1.3",
        body: { content: "hello me" },
      }),
      withId(admin.id)
    );
    expect(self.status).toBe(400);
  });

  it("persists a real message as the authenticated admin, notifies the recipient and audits", async () => {
    const beforeAudit = await prisma.auditLog.count({ where: { userId: admin.id, action: "ADMIN_MESSAGE_SENT" } });
    const res = await adminMessageRoute.POST(
      request(`/api/admin/users/${bob.id}/messages`, {
        method: "POST",
        token: admin.token,
        ip: "10.12.2.1",
        body: { content: "Account check-in from Nova" },
      }),
      withId(bob.id)
    );
    expect(res.status).toBe(201);
    const body = await json<{ message: { id: string; sender: { id: string } | null; content: string; silent: boolean }; conversationId: string }>(res);
    expect(body.message.sender?.id).toBe(admin.id);
    expect(body.message.content).toBe("Account check-in from Nova");
    expect(body.message.silent).toBe(false);

    const conv = await prisma.conversation.findUniqueOrThrow({
      where: { id: body.conversationId },
      include: { members: true },
    });
    expect(conv.type).toBe("PRIVATE");
    expect(conv.members.map((m) => m.userId).sort()).toEqual([admin.id, bob.id].sort());

    // Appears in recipient conversation history with the admin as sender.
    const history = await listMessages(body.conversationId, bob.id, { limit: 20 });
    const found = history.messages.find((m) => m.id === body.message.id);
    expect(found?.sender?.id).toBe(admin.id);

    // Creates an in-app notification for the recipient.
    const notifications = await prisma.notification.findMany({
      where: { userId: bob.id, dataJson: { path: ["messageId"], equals: body.message.id } },
    });
    expect(notifications.length).toBe(1);

    // Audit entry records sender/target/message.
    const audit = await prisma.auditLog.findFirst({
      where: { userId: admin.id, action: "ADMIN_MESSAGE_SENT", targetId: bob.id },
      orderBy: { createdAt: "desc" },
    });
    expect(audit).toBeTruthy();
    const before = beforeAudit;
    const after = await prisma.auditLog.count({ where: { userId: admin.id, action: "ADMIN_MESSAGE_SENT" } });
    expect(after).toBe(before + 1);

    // Silent messages persist but do not create notifications.
    const beforeNotif = await prisma.notification.count({ where: { userId: bob.id } });
    const silentRes = await adminMessageRoute.POST(
      request(`/api/admin/users/${bob.id}/messages`, {
        method: "POST",
        token: admin.token,
        ip: "10.12.2.2",
        body: { content: "Quiet follow-up", silent: true },
      }),
      withId(bob.id)
    );
    expect(silentRes.status).toBe(201);
    const silentBody = await json<{ message: { id: string; silent: boolean } }>(silentRes);
    expect(silentBody.message.silent).toBe(true);
    const afterNotif = await prisma.notification.count({ where: { userId: bob.id } });
    expect(afterNotif).toBe(beforeNotif);
  });

  it("supports sorting in the admin users listing", async () => {
    const res = await adminUsersRoute.GET(
      request("/api/admin/users?q=overhaul&sort=username&order=asc&pageSize=50", {
        token: admin.token,
        ip: "10.12.3.1",
      })
    );
    expect(res.status).toBe(200);
    const body = await json<{ users: Array<{ username: string }> }>(res);
    const names = body.users.map((u) => u.username);
    expect(names).toContain("overhaul_alice");
    expect([...names].sort()).toEqual(names);
  });
});
