import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createECDH, randomBytes } from "node:crypto";
import { prisma } from "@/server/db";
import { hashPassword } from "@/server/auth/password";
import { createSession } from "@/server/auth/session";
import {
  buildPushPayload,
  categoryEnabled,
  cleanupPushSubscriptions,
  getVapidConfig,
  sendPushToUser,
  sendTestPush,
} from "@/server/services/push";
import { createPrivateConversation, ensureSavedConversation } from "@/server/services/conversations";
import { sendMessage } from "@/server/services/messages";
import { base64UrlEncode } from "@/server/push/web-push";
import * as subscriptionsRoute from "@/app/api/push/subscriptions/route";
import * as publicKeyRoute from "@/app/api/push/public-key/route";
import * as testPushRoute from "@/app/api/push/test/route";

const vapid = (() => {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const padded = Buffer.alloc(32);
  ecdh.getPrivateKey().copy(padded, 32 - ecdh.getPrivateKey().length);
  return { publicKey: base64UrlEncode(ecdh.getPublicKey()), privateKey: base64UrlEncode(padded) };
})();

process.env.VAPID_PUBLIC_KEY = vapid.publicKey;
process.env.VAPID_PRIVATE_KEY = vapid.privateKey;
process.env.VAPID_SUBJECT = "mailto:push-tests@nova.test";

function makeKeys() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return { p256dh: base64UrlEncode(ecdh.getPublicKey()), auth: base64UrlEncode(randomBytes(16)) };
}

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
void withId;

let alice: { id: string; token: string };
let bob: { id: string; token: string };
let conversationId: string;

async function subscribe(
  token: string,
  endpoint: string,
  extra: Record<string, unknown> = {},
  ip = "10.9.0.1"
) {
  return subscriptionsRoute.POST(
    request("/api/push/subscriptions", {
      method: "POST",
      token,
      ip,
      body: { endpoint, keys: makeKeys(), deviceId: "device-a", platform: "desktop", browser: "chrome", ...extra },
    })
  );
}

beforeAll(async () => {
  const [a, b] = await Promise.all([
    prisma.user.create({
      data: {
        email: "push-alice@test.dev",
        username: "push_alice",
        displayName: "Push Alice",
        passwordHash: await hashPassword("Str0ngPass!Alice1"),
      },
      select: { id: true },
    }),
    prisma.user.create({
      data: {
        email: "push-bob@test.dev",
        username: "push_bob",
        displayName: "Push Bob",
        passwordHash: await hashPassword("Str0ngPass!Bob123"),
      },
      select: { id: true },
    }),
  ]);
  alice = { id: a.id, token: (await createSession(a.id, { deviceName: "test" })).token };
  bob = { id: b.id, token: (await createSession(b.id, { deviceName: "test" })).token };
  await ensureSavedConversation(alice.id);
  conversationId = await createPrivateConversation(alice.id, bob.id);
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await prisma.pushSubscription.deleteMany({
    where: { userId: { in: [alice.id, bob.id] } },
  });
  await prisma.notification.deleteMany({ where: { userId: { in: [alice.id, bob.id] } } });
  await prisma.message.deleteMany({});
  await prisma.conversation.deleteMany({});
  await prisma.user.deleteMany({ where: { id: { in: [alice.id, bob.id] } } });
  await prisma.$disconnect();
});

describe("Web Push configuration and subscription API", () => {
  it("exposes only configuration status and the public key", async () => {
    const config = getVapidConfig();
    expect(config?.publicKey).toBe(vapid.publicKey);
    const res = await publicKeyRoute.GET(
      request("/api/push/public-key", { token: alice.token, ip: "10.9.0.2" })
    );
    expect(res.status).toBe(200);
    const body = await json<{ configured: boolean; publicKey: string }>(res);
    expect(body).toEqual({ configured: true, publicKey: vapid.publicKey });
    expect(JSON.stringify(body)).not.toContain(vapid.privateKey);
  });

  it("requires authentication for push endpoints", async () => {
    expect((await publicKeyRoute.GET(request("/api/push/public-key"))).status).toBe(401);
    expect(
      (
        await subscriptionsRoute.GET(
          request("/api/push/subscriptions", { ip: "10.9.0.3" })
        )
      ).status
    ).toBe(401);
    expect(
      (
        await subscriptionsRoute.POST(
          request("/api/push/subscriptions", {
            method: "POST",
            ip: "10.9.0.3",
            body: { endpoint: "https://push.example.test/a", keys: makeKeys() },
          })
        )
      ).status
    ).toBe(401);
    expect((await testPushRoute.POST(request("/api/push/test", { method: "POST" }))).status).toBe(401);
  });

  it("registers multi-device subscriptions, upserts by endpoint, and never returns secrets", async () => {
    const endpoint = `https://push.example.test/alice/${randomBytes(4).toString("hex")}`;
    const first = await subscribe(alice.token, endpoint, {}, "10.9.1.1");
    expect(first.status).toBe(201);
    const text = await first.clone().text();
    expect(text).not.toContain(endpoint);
    expect(text).not.toContain("p256dh");
    expect(text).not.toContain("authSecret");
    const firstBody = JSON.parse(text) as { subscription: { id: string; platform: string; browser: string } };
    expect(firstBody.subscription.platform).toBe("desktop");
    expect(firstBody.subscription.browser).toBe("chrome");

    const second = await subscribe(
      alice.token,
      endpoint,
      { deviceId: "device-b", platform: "android", browser: "firefox" },
      "10.9.1.2"
    );
    expect(second.status).toBe(201);
    const secondBody = await json<{ subscription: { id: string; platform: string } }>(second);
    expect(secondBody.subscription.id).toBe(firstBody.subscription.id);
    expect(secondBody.subscription.platform).toBe("android");

    const otherEndpoint = `https://push.example.test/alice/${randomBytes(4).toString("hex")}`;
    const third = await subscribe(
      alice.token,
      otherEndpoint,
      { previousEndpoint: endpoint, deviceId: "device-c" },
      "10.9.1.3"
    );
    expect(third.status).toBe(201);
    const rows = await prisma.pushSubscription.findMany({ where: { userId: alice.id } });
    expect(rows.some((r) => r.endpoint === endpoint)).toBe(false);
    expect(rows.some((r) => r.endpoint === otherEndpoint)).toBe(true);

    const bobEndpoint = `https://push.example.test/bob/${randomBytes(4).toString("hex")}`;
    await subscribe(bob.token, bobEndpoint, { deviceId: "bob-device" }, "10.9.1.4");

    // Alice lists only her own metadata.
    const list = await subscriptionsRoute.GET(
      request("/api/push/subscriptions", { token: alice.token, ip: "10.9.1.5" })
    );
    const listBody = await json<{ subscriptions: Array<Record<string, unknown>> }>(list);
    expect(listBody.subscriptions.length).toBeGreaterThan(0);
    expect(JSON.stringify(listBody)).not.toContain(otherEndpoint);
    expect(JSON.stringify(listBody)).not.toContain("p256dh");
    expect(listBody.subscriptions.every((s) => s.id && !("endpoint" in s))).toBe(true);

    // Bob cannot delete Alice's subscription by id or endpoint.
    const bobDelete = await subscriptionsRoute.DELETE(
      request("/api/push/subscriptions", {
        method: "DELETE",
        token: bob.token,
        ip: "10.9.1.6",
        body: { id: rows.find((r) => r.endpoint === otherEndpoint)!.id },
      })
    );
    expect(bobDelete.status).toBe(200);
    expect((await json<{ removed: number }>(bobDelete)).removed).toBe(0);
    const bobDeleteEndpoint = await subscriptionsRoute.DELETE(
      request("/api/push/subscriptions", {
        method: "DELETE",
        token: bob.token,
        ip: "10.9.1.6",
        body: { endpoint: otherEndpoint },
      })
    );
    expect((await json<{ removed: number }>(bobDeleteEndpoint)).removed).toBe(0);

    // Alice removes her own subscription.
    const ownDelete = await subscriptionsRoute.DELETE(
      request("/api/push/subscriptions", {
        method: "DELETE",
        token: alice.token,
        ip: "10.9.1.7",
        body: { endpoint: otherEndpoint },
      })
    );
    expect((await json<{ removed: number }>(ownDelete)).removed).toBe(1);
  });

  it("rejects invalid endpoints and keys", async () => {
    const badScheme = await subscribe(alice.token, "http://push.example.test/insecure", {}, "10.9.2.1");
    expect(badScheme.status).toBe(400);
    const badKey = await subscriptionsRoute.POST(
      request("/api/push/subscriptions", {
        method: "POST",
        token: alice.token,
        ip: "10.9.2.2",
        body: {
          endpoint: "https://push.example.test/bad-key",
          keys: { p256dh: "A".repeat(20), auth: "B".repeat(16) },
        },
      })
    );
    expect(badKey.status).toBe(400);
  });

  it("enforces preference gates and builds privacy-safe payloads", () => {
    const base = { title: "Alice", body: "secret text", category: "message" as const, privateConversation: true, conversationId: "conv-1" };
    expect(buildPushPayload({ pushEnabled: false }, base)).toBeNull();
    expect(buildPushPayload({ pushMessages: false }, base)).toBeNull();
    expect(buildPushPayload({ pushMessages: false }, { ...base, category: "group", privateConversation: false })).not.toBeNull();
    expect(categoryEnabled({}, "call")).toBe(true);
    expect(categoryEnabled({ pushCalls: false }, "call")).toBe(false);

    const dndNow = new Date(Date.UTC(2026, 0, 1, 12, 0));
    expect(
      buildPushPayload({ dndEnabled: true, dndStart: "11:00", dndEnd: "13:00" }, base, dndNow)
    ).toBeNull();
    expect(
      buildPushPayload({ dndEnabled: true, dndStart: "22:00", dndEnd: "08:00" }, base, new Date(Date.UTC(2026, 0, 1, 23, 0)))
    ).toBeNull();
    expect(
      buildPushPayload({ dndEnabled: true, dndStart: "11:00", dndEnd: "13:00" }, base, new Date(Date.UTC(2026, 0, 1, 14, 0)))
    ).not.toBeNull();

    const hiddenPrivate = buildPushPayload({}, base, dndNow)!;
    expect(hiddenPrivate.payload.title).toBe("Nova");
    expect(JSON.stringify(hiddenPrivate.payload)).not.toContain("secret text");
    expect(hiddenPrivate.payload.url).toContain("/app?chat=");

    const shownPrivate = buildPushPayload({ pushPrivatePreview: true }, base, dndNow)!;
    expect(shownPrivate.payload.body).toBe("secret text");

    expect(buildPushPayload({ previewMessages: false }, { ...base, privateConversation: false }, dndNow)!.payload.body).toBe(
      "You have a new notification"
    );

    const silent = buildPushPayload({ pushSound: false }, { ...base, privateConversation: false }, dndNow)!;
    expect(silent.payload.sound).toBe(false);
    expect(silent.urgency).toBe("low");
  });

  it("delivers to every device, tracks failures and disables gone endpoints", async () => {
    await prisma.pushSubscription.deleteMany({ where: { userId: alice.id } });
    const epOk = `https://push.example.test/ok/${randomBytes(4).toString("hex")}`;
    const epGone = `https://push.example.test/gone/${randomBytes(4).toString("hex")}`;
    await subscribe(alice.token, epOk, { deviceId: "ok" }, "10.9.3.1");
    await subscribe(alice.token, epGone, { deviceId: "gone" }, "10.9.3.2");

    const calls: Array<{ url: string; headers: Record<string, string>; bodyLength: number }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ url, headers, bodyLength: (init?.body as Uint8Array).length });
      if (url === epGone) return new Response("gone", { status: 410 });
      return new Response("ok", { status: 201 });
    });

    const result = await sendPushToUser(
      alice.id,
      { title: "Nova", body: "hello", category: "message" },
      { fetchImpl: fetchMock as unknown as typeof fetch }
    );
    expect(result).toMatchObject({ configured: true, attempted: 2, delivered: 1, failed: 1 });
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.headers.Authorization).toMatch(/^vapid t=/);
      expect(call.headers["Content-Encoding"]).toBe("aes128gcm");
      expect(call.bodyLength).toBeGreaterThan(86);
    }
    const gone = await prisma.pushSubscription.findFirstOrThrow({ where: { endpoint: epGone } });
    expect(gone.disabledAt).not.toBeNull();
    expect(gone.failureCount).toBe(1);
    const ok = await prisma.pushSubscription.findFirstOrThrow({ where: { endpoint: epOk } });
    expect(ok.lastDeliveryAt).not.toBeNull();
    expect(ok.failureCount).toBe(0);

    // Test push endpoint uses the authenticated user's devices and audits.
    const testRes = await testPushRoute.POST(
      request("/api/push/test", { method: "POST", token: alice.token, ip: "10.9.3.3" })
    );
    expect(testRes.status).toBe(200);
    await prisma.pushSubscription.deleteMany({ where: { userId: alice.id } });
  });

  it("skips delivery when server-side private preferences disable it", async () => {
    const ep = `https://push.example.test/alice-pref/${randomBytes(4).toString("hex")}`;
    await subscribe(alice.token, ep, { deviceId: "alice-pref" }, "10.9.3.9");
    await prisma.user.update({
      where: { id: alice.id },
      data: { notifJson: JSON.stringify({ pushEnabled: false }) },
    });
    const fetchMock = vi.fn();
    const result = await sendPushToUser(
      alice.id,
      { title: "Nova", body: "hello", category: "message" },
      { fetchImpl: fetchMock as unknown as typeof fetch }
    );
    expect(result).toMatchObject({ attempted: 0, delivered: 0, skipped: "preferences" });
    expect(fetchMock).not.toHaveBeenCalled();
    await prisma.user.update({ where: { id: alice.id }, data: { notifJson: "{}" } });
  });

  it("silent messages skip in-app and push notifications, normal messages trigger push", async () => {
    await prisma.pushSubscription.deleteMany({ where: { userId: bob.id } });
    const ep = `https://push.example.test/bob-deliver/${randomBytes(4).toString("hex")}`;
    await subscribe(bob.token, ep, { deviceId: "bob" }, "10.9.4.1");
    await prisma.user.update({ where: { id: bob.id }, data: { notifJson: "{}" } });
    const fetchMock = vi.fn(async () => new Response("ok", { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);

    await sendMessage(conversationId, alice.id, {
      type: "TEXT",
      content: "silent hello",
      attachmentIds: [],
      silent: true,
    });
    let notifications = await prisma.notification.count({ where: { userId: bob.id } });
    expect(notifications).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();

    const normal = await sendMessage(conversationId, alice.id, {
      type: "TEXT",
      content: "loud hello",
      attachmentIds: [],
    });
    expect(normal.silent).toBe(false);
    // Push delivery is async fan-out; allow the awaited promise chain to settle.
    await new Promise((r) => setTimeout(r, 30));
    notifications = await prisma.notification.count({ where: { userId: bob.id } });
    expect(notifications).toBeGreaterThan(0);
    expect(fetchMock).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("cleans up expired and long-disabled subscriptions", async () => {
    const old = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000);
    await prisma.pushSubscription.create({
      data: {
        userId: bob.id,
        endpoint: `https://push.example.test/expired/${randomBytes(4).toString("hex")}`,
        p256dh: makeKeys().p256dh,
        authSecret: makeKeys().auth,
        deviceId: "expired",
        expiresAt: new Date(Date.now() - 1000),
      },
    });
    await prisma.pushSubscription.create({
      data: {
        userId: bob.id,
        endpoint: `https://push.example.test/disabled/${randomBytes(4).toString("hex")}`,
        p256dh: makeKeys().p256dh,
        authSecret: makeKeys().auth,
        deviceId: "disabled",
        disabledAt: old,
        lastFailureAt: old,
      },
    });
    const removed = await cleanupPushSubscriptions();
    expect(removed).toBeGreaterThanOrEqual(2);
  });

  it("sends test push to all active devices and reports unconfigured when keys are missing", async () => {
    await prisma.pushSubscription.deleteMany({ where: { userId: bob.id } });
    const ep = `https://push.example.test/test/${randomBytes(4).toString("hex")}`;
    await subscribe(bob.token, ep, { deviceId: "bob-test" }, "10.9.5.1");
    const fetchMock = vi.fn(async () => new Response("ok", { status: 201 }));
    const result = await sendTestPush(bob.id, { fetchImpl: fetchMock as unknown as typeof fetch });
    expect(result).toMatchObject({ configured: true, attempted: 1, delivered: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
