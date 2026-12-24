import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { hashPassword } from "@/server/auth/password";
import { createSession, validateSessionToken } from "@/server/auth/session";
import { ensureSavedConversation, createPrivateConversation } from "@/server/services/conversations";
import { sendMessage } from "@/server/services/messages";
import { resetLimit } from "@/server/security/rate-limit";

import * as overviewRoute from "@/app/api/admin/overview/route";
import * as usersRoute from "@/app/api/admin/users/route";
import * as userRoute from "@/app/api/admin/users/[id]/route";
import * as userRestoreRoute from "@/app/api/admin/users/[id]/restore/route";
import * as userRevokeRoute from "@/app/api/admin/users/[id]/revoke-sessions/route";
import * as conversationsRoute from "@/app/api/admin/conversations/route";
import * as conversationRoute from "@/app/api/admin/conversations/[id]/route";
import * as conversationRestoreRoute from "@/app/api/admin/conversations/[id]/restore/route";
import * as messagesRoute from "@/app/api/admin/messages/route";
import * as messageRoute from "@/app/api/admin/messages/[id]/route";
import * as reportsRoute from "@/app/api/admin/reports/route";
import * as reportRoute from "@/app/api/admin/reports/[id]/route";
import * as auditRoute from "@/app/api/admin/audit/route";
import * as aiRoute from "@/app/api/admin/ai/route";
import * as contactsRoute from "@/app/api/contacts/route";
import * as conversationsListRoute from "@/app/api/conversations/route";
import * as conversationGetRoute from "@/app/api/conversations/[id]/route";
import * as loginRoute from "@/app/api/auth/login/route";

let admin: { id: string; token: string };
let alice: { id: string; token: string };
let bob: { id: string; token: string };
let conversationId: string;
let messageId: string;
let createdUserId = "";
const createdPassword = "Adm1nTest!User2026";

function request(
  path: string,
  opts: { method?: string; token?: string; body?: unknown } = {}
): NextRequest {
  const method = opts.method ?? "GET";
  const mutating = method !== "GET" && method !== "HEAD";
  return new NextRequest(`http://localhost:3000${path}`, {
    method,
    headers: {
      ...(opts.body !== undefined || mutating ? { "content-type": "application/json" } : {}),
      ...(opts.token ? { cookie: `nova_session=${opts.token}` } : {}),
    },
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
}

function withId(id: string) {
  return { params: Promise.resolve({ id }) } as never;
}

async function json<T = Record<string, unknown>>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

beforeAll(async () => {
  const [adminUser, aliceUser, bobUser] = await Promise.all([
    prisma.user.create({
      data: {
        email: "admin-test@nova.test",
        username: "admin_test",
        displayName: "Admin Test",
        passwordHash: await hashPassword("Adm1nTest!Root2026"),
        role: "SUPER_ADMIN",
        emailVerified: new Date(),
      },
      select: { id: true },
    }),
    prisma.user.create({
      data: {
        email: "admin-alice@test.dev",
        username: "admin_alice",
        displayName: "Admin Alice",
        passwordHash: await hashPassword("Adm1nTest!Alice2026"),
      },
      select: { id: true },
    }),
    prisma.user.create({
      data: {
        email: "admin-bob@test.dev",
        username: "admin_bob",
        displayName: "Admin Bob",
        passwordHash: await hashPassword("Adm1nTest!Bob2026"),
      },
      select: { id: true },
    }),
  ]);
  admin = { id: adminUser.id, token: (await createSession(adminUser.id, {})).token };
  alice = { id: aliceUser.id, token: (await createSession(aliceUser.id, {})).token };
  bob = { id: bobUser.id, token: (await createSession(bobUser.id, {})).token };
  await ensureSavedConversation(admin.id);
  await ensureSavedConversation(alice.id);
  await ensureSavedConversation(bob.id);
  conversationId = await createPrivateConversation(alice.id, bob.id);
  const message = await sendMessage(conversationId, alice.id, {
    type: "TEXT",
    content: "reported message content",
    attachmentIds: [],
  });
  messageId = message.id;
});

afterAll(async () => {
  await prisma.report.deleteMany({});
  await prisma.message.deleteMany({});
  await prisma.conversation.deleteMany({});
  await prisma.session.deleteMany({});
  await prisma.auditLog.deleteMany({});
  await prisma.user.deleteMany({});
  await prisma.$disconnect();
});

describe("super admin authorization", () => {
  it("rejects unauthenticated admin requests with 401", async () => {
    const res = await overviewRoute.GET(request("/api/admin/overview"));
    expect(res.status).toBe(401);
  });

  it("rejects authenticated non-admin users with 403 on every admin family", async () => {
    const calls: Array<Promise<Response>> = [
      overviewRoute.GET(request("/api/admin/overview", { token: alice.token })),
      usersRoute.GET(request("/api/admin/users", { token: alice.token })),
      usersRoute.POST(
        request("/api/admin/users", { method: "POST", token: alice.token, body: { email: "x@y.dev" } })
      ),
      conversationsRoute.GET(request("/api/admin/conversations", { token: alice.token })),
      messagesRoute.GET(request("/api/admin/messages", { token: alice.token })),
      reportsRoute.GET(request("/api/admin/reports", { token: alice.token })),
      auditRoute.GET(request("/api/admin/audit", { token: alice.token })),
      aiRoute.GET(request("/api/admin/ai", { token: alice.token })),
    ];
    const results = await Promise.all(calls);
    for (const res of results) expect(res.status).toBe(403);
    const count = await prisma.user.count({ where: { email: "x@y.dev" } });
    expect(count).toBe(0);
  });

  it("allows a SUPER_ADMIN to load the overview without sensitive fields", async () => {
    const res = await overviewRoute.GET(request("/api/admin/overview", { token: admin.token }));
    expect(res.status).toBe(200);
    const body = await json<{
      users: { total: number; admins: number };
      reports: { total: number };
    }>(res);
    expect(body.users.total).toBeGreaterThanOrEqual(3);
    expect(body.users.admins).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(body)).not.toContain("passwordHash");
  });

  it("a suspended super admin loses API access immediately", async () => {
    const tempAdmin = await prisma.user.create({
      data: {
        email: "admin-temp@nova.test",
        username: "admin_temp",
        displayName: "Temp Admin",
        passwordHash: await hashPassword("Adm1nTest!Temp2026"),
        role: "SUPER_ADMIN",
      },
      select: { id: true },
    });
    const session = await createSession(tempAdmin.id, {});
    await prisma.user.update({ where: { id: tempAdmin.id }, data: { suspendedAt: new Date() } });
    const res = await overviewRoute.GET(
      request("/api/admin/overview", { token: session.token })
    );
    expect(res.status).toBe(401);
    await prisma.user.delete({ where: { id: tempAdmin.id } });
  });
});

describe("user management", () => {
  it("lists users with safe projections (no password hashes)", async () => {
    const res = await usersRoute.GET(
      request("/api/admin/users?q=admin_alice", { token: admin.token })
    );
    expect(res.status).toBe(200);
    const body = await json<{ users: Array<Record<string, unknown>>; total: number }>(res);
    expect(body.total).toBe(1);
    expect(body.users[0]?.username).toBe("admin_alice");
    expect(body.users[0]?.passwordHash).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain("passwordHash");
  });

  it("creates a user with role and provisions supporting records", async () => {
    const res = await usersRoute.POST(
      request("/api/admin/users", {
        method: "POST",
        token: admin.token,
        body: {
          email: "managed@test.dev",
          username: "managed_user",
          displayName: "Managed User",
          password: createdPassword,
          role: "USER",
        },
      })
    );
    expect(res.status).toBe(201);
    const body = await json<{ user: { id: string; role: string }; passwordHash?: unknown }>(res);
    createdUserId = body.user.id;
    expect(body.user.role).toBe("USER");
    expect(body.passwordHash).toBeUndefined();

    const saved = await prisma.conversation.findFirst({
      where: { type: "SAVED", members: { some: { userId: createdUserId } } },
    });
    expect(saved).not.toBeNull();
  });

  it("rejects duplicate email/username and weak passwords", async () => {
    const weak = await usersRoute.POST(
      request("/api/admin/users", {
        method: "POST",
        token: admin.token,
        body: {
          email: "weak@test.dev",
          username: "weak_user",
          displayName: "Weak",
          password: "short",
        },
      })
    );
    expect(weak.status).toBe(400);

    const duplicate = await usersRoute.POST(
      request("/api/admin/users", {
        method: "POST",
        token: admin.token,
        body: {
          email: "admin-bob@test.dev",
          username: "another_unique_name",
          displayName: "Duplicate",
          password: "Adm1nTest!Dup2026",
        },
      })
    );
    expect(duplicate.status).toBe(409);
  });

  it("prevents self role changes, self suspension and self deletion", async () => {
    const role = await userRoute.PATCH(
      request(`/api/admin/users/${admin.id}`, {
        method: "PATCH",
        token: admin.token,
        body: { role: "USER" },
      }),
      withId(admin.id)
    );
    expect(role.status).toBe(400);

    const suspend = await userRoute.PATCH(
      request(`/api/admin/users/${admin.id}`, {
        method: "PATCH",
        token: admin.token,
        body: { suspended: true },
      }),
      withId(admin.id)
    );
    expect(suspend.status).toBe(400);

    const del = await userRoute.DELETE(
      request(`/api/admin/users/${admin.id}`, { method: "DELETE", token: admin.token }),
      withId(admin.id)
    );
    expect(del.status).toBe(400);
  });

  it("suspending revokes sessions, blocks login and blocks API access; unsuspending restores", async () => {
    const managed = await prisma.user.findUniqueOrThrow({ where: { id: createdUserId } });
    expect(managed.role).toBe("USER");
    const session = await createSession(createdUserId, {});

    const suspend = await userRoute.PATCH(
      request(`/api/admin/users/${createdUserId}`, {
        method: "PATCH",
        token: admin.token,
        body: { suspended: true, suspendedReason: "Abuse investigation" },
      }),
      withId(createdUserId)
    );
    expect(suspend.status).toBe(200);
    const suspendBody = await json<{ user: { suspendedAt: string | null }; revokedSessions: number }>(
      suspend
    );
    expect(suspendBody.user.suspendedAt).toBeTruthy();
    expect(suspendBody.revokedSessions).toBeGreaterThanOrEqual(1);

    await expect(validateSessionToken(session.token)).rejects.toMatchObject({ status: 401 });

    resetLimit("login", "id:managed@test.dev");
    resetLimit("login", "ip:local");
    const blockedLogin = await loginRoute.POST(
      request("/api/auth/login", {
        method: "POST",
        body: { identifier: "managed@test.dev", password: createdPassword },
      })
    );
    expect(blockedLogin.status).toBe(403);
    const blockedBody = await json<{ error: { code: string } }>(blockedLogin);
    expect(blockedBody.error.code).toBe("account_suspended");

    const restore = await userRoute.PATCH(
      request(`/api/admin/users/${createdUserId}`, {
        method: "PATCH",
        token: admin.token,
        body: { suspended: false },
      }),
      withId(createdUserId)
    );
    expect(restore.status).toBe(200);

    resetLimit("login", "id:managed@test.dev");
    resetLimit("login", "ip:local");
    const okLogin = await loginRoute.POST(
      request("/api/auth/login", {
        method: "POST",
        body: { identifier: "managed@test.dev", password: createdPassword },
      })
    );
    expect(okLogin.status).toBe(200);
    const okBody = await json<{ user: { role: string } }>(okLogin);
    expect(okBody.user.role).toBe("USER");
  });

  it("admin password reset revokes existing sessions immediately", async () => {
    const s1 = await createSession(createdUserId, {});
    const s2 = await createSession(createdUserId, {});
    const res = await userRoute.PATCH(
      request(`/api/admin/users/${createdUserId}`, {
        method: "PATCH",
        token: admin.token,
        body: { password: "Adm1nTest!Reset2026" },
      }),
      withId(createdUserId)
    );
    expect(res.status).toBe(200);
    const body = await json<{ revokedSessions: number }>(res);
    expect(body.revokedSessions).toBeGreaterThanOrEqual(2);
    await expect(validateSessionToken(s1.token)).rejects.toMatchObject({ status: 401 });
    await expect(validateSessionToken(s2.token)).rejects.toMatchObject({ status: 401 });

    resetLimit("login", "id:managed@test.dev");
    resetLimit("login", "ip:local");
    const oldPass = await loginRoute.POST(
      request("/api/auth/login", {
        method: "POST",
        body: { identifier: "managed@test.dev", password: createdPassword },
      })
    );
    expect(oldPass.status).toBe(401);
    resetLimit("login", "id:managed@test.dev");
    resetLimit("login", "ip:local");
    const newPass = await loginRoute.POST(
      request("/api/auth/login", {
        method: "POST",
        body: { identifier: "managed@test.dev", password: "Adm1nTest!Reset2026" },
      })
    );
    expect(newPass.status).toBe(200);
  });

  it("revoke-sessions endpoint invalidates all active sessions for a user", async () => {
    const a = await createSession(createdUserId, {});
    const b = await createSession(createdUserId, {});
    const res = await userRevokeRoute.POST(
      request(`/api/admin/users/${createdUserId}/revoke-sessions`, {
        method: "POST",
        token: admin.token,
      }),
      withId(createdUserId)
    );
    expect(res.status).toBe(200);
    await expect(validateSessionToken(a.token)).rejects.toMatchObject({ status: 401 });
    await expect(validateSessionToken(b.token)).rejects.toMatchObject({ status: 401 });
  });

  it("soft-delete revokes access and restore re-enables the account", async () => {
    const session = await createSession(createdUserId, {});
    const del = await userRoute.DELETE(
      request(`/api/admin/users/${createdUserId}`, { method: "DELETE", token: admin.token }),
      withId(createdUserId)
    );
    expect(del.status).toBe(200);
    await expect(validateSessionToken(session.token)).rejects.toMatchObject({ status: 401 });
    const deleted = await prisma.user.findUniqueOrThrow({ where: { id: createdUserId } });
    expect(deleted.deletedAt).not.toBeNull();

    const restore = await userRestoreRoute.POST(
      request(`/api/admin/users/${createdUserId}/restore`, {
        method: "POST",
        token: admin.token,
      }),
      withId(createdUserId)
    );
    expect(restore.status).toBe(200);
    const restored = await prisma.user.findUniqueOrThrow({ where: { id: createdUserId } });
    expect(restored.deletedAt).toBeNull();
  });

  it("returns 404 for unknown users", async () => {
    const res = await userRoute.GET(
      request("/api/admin/users/does_not_exist", { token: admin.token }),
      withId("does_not_exist")
    );
    expect(res.status).toBe(404);
  });
});

describe("conversation and message moderation", () => {
  it("lists conversations with creator info and counts", async () => {
    const res = await conversationsRoute.GET(
      request(`/api/admin/conversations?q=${conversationId}`, { token: admin.token })
    );
    expect(res.status).toBe(200);
    const body = await json<{
      conversations: Array<{ id: string; createdBy: unknown; _count: { members: number; messages: number } }>;
    }>(res);
    const found = body.conversations.find((c) => c.id === conversationId);
    expect(found).toBeTruthy();
    expect(found?._count.members).toBe(2);
    expect(found?._count.messages).toBeGreaterThanOrEqual(1);
  });

  it("edits conversation metadata and audits it", async () => {
    const res = await conversationRoute.PATCH(
      request(`/api/admin/conversations/${conversationId}`, {
        method: "PATCH",
        token: admin.token,
        body: { title: "Moderated title", description: "Updated by admin" },
      }),
      withId(conversationId)
    );
    expect(res.status).toBe(200);
    const body = await json<{ conversation: { title: string; description: string } }>(res);
    expect(body.conversation.title).toBe("Moderated title");
    expect(body.conversation.description).toBe("Updated by admin");
  });

  it("soft-deleted conversations are hidden from member APIs until restored", async () => {
    const del = await conversationRoute.DELETE(
      request(`/api/admin/conversations/${conversationId}`, {
        method: "DELETE",
        token: admin.token,
      }),
      withId(conversationId)
    );
    expect(del.status).toBe(200);

    const list = await conversationsListRoute.GET(
      request("/api/conversations", { token: alice.token })
    );
    expect(list.status).toBe(200);
    const listBody = await json<{ conversations: Array<{ id: string }> }>(list);
    expect(listBody.conversations.some((c) => c.id === conversationId)).toBe(false);

    const direct = await conversationGetRoute.GET(
      request(`/api/conversations/${conversationId}`, { token: alice.token }),
      withId(conversationId)
    );
    expect(direct.status).toBe(404);

    const restore = await conversationRestoreRoute.POST(
      request(`/api/admin/conversations/${conversationId}/restore`, {
        method: "POST",
        token: admin.token,
      }),
      withId(conversationId)
    );
    expect(restore.status).toBe(200);

    const directAfter = await conversationGetRoute.GET(
      request(`/api/conversations/${conversationId}`, { token: alice.token }),
      withId(conversationId)
    );
    expect(directAfter.status).toBe(200);
  });

  it("moderates messages by soft delete and restore", async () => {
    const list = await messagesRoute.GET(
      request(`/api/admin/messages?conversationId=${conversationId}`, { token: admin.token })
    );
    expect(list.status).toBe(200);
    const listBody = await json<{ messages: Array<{ id: string; content: string }> }>(list);
    expect(listBody.messages.some((m) => m.id === messageId && m.content === "reported message content")).toBe(
      true
    );

    const del = await messageRoute.PATCH(
      request(`/api/admin/messages/${messageId}`, {
        method: "PATCH",
        token: admin.token,
        body: { deleted: true },
      }),
      withId(messageId)
    );
    expect(del.status).toBe(200);
    const deletedRow = await prisma.message.findUniqueOrThrow({ where: { id: messageId } });
    expect(deletedRow.deletedAt).not.toBeNull();
    expect(deletedRow.deletedForAll).toBe(true);

    const restore = await messageRoute.PATCH(
      request(`/api/admin/messages/${messageId}`, {
        method: "PATCH",
        token: admin.token,
        body: { deleted: false },
      }),
      withId(messageId)
    );
    expect(restore.status).toBe(200);
    const restoredRow = await prisma.message.findUniqueOrThrow({ where: { id: messageId } });
    expect(restoredRow.deletedAt).toBeNull();
    expect(restoredRow.deletedForAll).toBe(false);
  });

  it("returns 404 for unknown conversations/messages", async () => {
    const conv = await conversationRoute.PATCH(
      request("/api/admin/conversations/missing", {
        method: "PATCH",
        token: admin.token,
        body: { title: "x" },
      }),
      withId("missing")
    );
    expect(conv.status).toBe(404);
    const msg = await messageRoute.PATCH(
      request("/api/admin/messages/missing", {
        method: "PATCH",
        token: admin.token,
        body: { deleted: true },
      }),
      withId("missing")
    );
    expect(msg.status).toBe(404);
  });
});

describe("report moderation queue", () => {
  let reportId = "";

  it("user-submitted reports appear with target previews", async () => {
    const reportRes = await contactsRoute.POST(
      request("/api/contacts", {
        method: "POST",
        token: alice.token,
        body: {
          action: "report",
          targetType: "MESSAGE",
          targetId: messageId,
          reason: "Harassment in chat",
        },
      })
    );
    expect(reportRes.status).toBe(200);
    const row = await prisma.report.findFirstOrThrow({ where: { targetId: messageId } });
    reportId = row.id;

    const list = await reportsRoute.GET(
      request("/api/admin/reports?status=OPEN", { token: admin.token })
    );
    expect(list.status).toBe(200);
    const body = await json<{
      reports: Array<{
        id: string;
        status: string;
        reporter: { username: string };
        target: { exists: boolean; content?: string; sender?: { username: string } };
      }>;
    }>(list);
    const report = body.reports.find((r) => r.id === reportId);
    expect(report).toBeTruthy();
    expect(report?.status).toBe("OPEN");
    expect(report?.reporter.username).toBe("admin_alice");
    expect(report?.target.exists).toBe(true);
    expect(report?.target.content).toBe("reported message content");
    expect(report?.target.sender?.username).toBe("admin_alice");
  });

  it("resolves with a note, records resolver, reopens and dismisses", async () => {
    const resolved = await reportRoute.PATCH(
      request(`/api/admin/reports/${reportId}`, {
        method: "PATCH",
        token: admin.token,
        body: { status: "RESOLVED", resolutionNote: "Warning issued to sender" },
      }),
      withId(reportId)
    );
    expect(resolved.status).toBe(200);
    const resolvedBody = await json<{
      report: { status: string; resolvedById: string | null; resolutionNote: string; resolvedAt: string | null };
    }>(resolved);
    expect(resolvedBody.report.status).toBe("RESOLVED");
    expect(resolvedBody.report.resolvedById).toBe(admin.id);
    expect(resolvedBody.report.resolutionNote).toBe("Warning issued to sender");
    expect(resolvedBody.report.resolvedAt).toBeTruthy();

    const reopened = await reportRoute.PATCH(
      request(`/api/admin/reports/${reportId}`, {
        method: "PATCH",
        token: admin.token,
        body: { status: "OPEN" },
      }),
      withId(reportId)
    );
    expect(reopened.status).toBe(200);
    const reopenedBody = await json<{
      report: { status: string; resolvedById: string | null; resolvedAt: string | null };
    }>(reopened);
    expect(reopenedBody.report.status).toBe("OPEN");
    expect(reopenedBody.report.resolvedById).toBeNull();
    expect(reopenedBody.report.resolvedAt).toBeNull();

    const dismissed = await reportRoute.PATCH(
      request(`/api/admin/reports/${reportId}`, {
        method: "PATCH",
        token: admin.token,
        body: { status: "DISMISSED", resolutionNote: "No policy violation" },
      }),
      withId(reportId)
    );
    expect(dismissed.status).toBe(200);
    const dismissedBody = await json<{ report: { status: string } }>(dismissed);
    expect(dismissedBody.report.status).toBe("DISMISSED");
  });

  it("returns 404 for unknown reports", async () => {
    const res = await reportRoute.PATCH(
      request("/api/admin/reports/missing", {
        method: "PATCH",
        token: admin.token,
        body: { status: "DISMISSED" },
      }),
      withId("missing")
    );
    expect(res.status).toBe(404);
  });
});

describe("audit trail and AI statistics", () => {
  it("records every admin mutation in the audit log with actor, target and metadata", async () => {
    const res = await auditRoute.GET(
      request("/api/admin/audit?limit=100", { token: admin.token })
    );
    expect(res.status).toBe(200);
    const body = await json<{
      logs: Array<{
        action: string;
        userId: string | null;
        targetType: string | null;
        targetId: string | null;
        meta: Record<string, unknown>;
      }>;
      total: number;
    }>(res);
    const actions = new Set(body.logs.map((l) => l.action));
    for (const expected of [
      "ADMIN_USER_CREATED",
      "ADMIN_USER_UPDATED",
      "ADMIN_USER_PASSWORD_RESET",
      "ADMIN_USER_SESSIONS_REVOKED",
      "ADMIN_USER_DELETED",
      "ADMIN_USER_RESTORED",
      "ADMIN_CONVERSATION_UPDATED",
      "ADMIN_CONVERSATION_DELETED",
      "ADMIN_CONVERSATION_RESTORED",
      "ADMIN_MESSAGE_DELETED",
      "ADMIN_MESSAGE_RESTORED",
      "ADMIN_REPORT_UPDATED",
    ]) {
      expect(actions.has(expected), `missing audit action ${expected}`).toBe(true);
    }
    const created = body.logs.find((l) => l.action === "ADMIN_USER_CREATED");
    expect(created?.userId).toBe(admin.id);
    expect(created?.targetId).toBe(createdUserId);
    expect(created?.meta.role).toBe("USER");
  });

  it("filters audit logs by action and hides them from non-admins", async () => {
    const res = await auditRoute.GET(
      request("/api/admin/audit?action=ADMIN_REPORT_UPDATED", { token: admin.token })
    );
    expect(res.status).toBe(200);
    const body = await json<{ logs: Array<{ action: string }> }>(res);
    expect(body.logs.length).toBeGreaterThanOrEqual(3);
    expect(body.logs.every((l) => l.action === "ADMIN_REPORT_UPDATED")).toBe(true);

    const denied = await auditRoute.GET(
      request("/api/admin/audit", { token: alice.token })
    );
    expect(denied.status).toBe(403);
  });

  it("returns platform AI usage statistics for admins only", async () => {
    const adminRes = await aiRoute.GET(
      request("/api/admin/ai?days=30", { token: admin.token })
    );
    expect(adminRes.status).toBe(200);
    const body = await json<{
      days: number;
      totals: { requests: number; tokensIn: number; tokensOut: number };
      byProvider: unknown[];
      byPurpose: unknown[];
      executions: { byStatus: unknown[]; recent: unknown[] };
    }>(adminRes);
    expect(body.days).toBe(30);
    expect(typeof body.totals.requests).toBe("number");
    expect(Array.isArray(body.byProvider)).toBe(true);
    expect(Array.isArray(body.byPurpose)).toBe(true);
    expect(Array.isArray(body.executions.recent)).toBe(true);

    const denied = await aiRoute.GET(request("/api/admin/ai", { token: alice.token }));
    expect(denied.status).toBe(403);
  });

  it("rejects invalid pagination/filter parameters", async () => {
    const res = await usersRoute.GET(
      request("/api/admin/users?limit=5000&status=weird", { token: admin.token })
    );
    expect(res.status).toBe(400);
  });
});
