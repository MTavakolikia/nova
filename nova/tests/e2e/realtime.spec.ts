import type { Browser, Page } from "@playwright/test";
import {
  test,
  expect,
  BASE_URL,
  createUser,
  openWorkspace,
  createPrivateConversation,
  addContact,
  apiAs,
  sessionFor,
  db,
  unique,
  waitFor,
} from "./helpers";

function bubble(page: Page, text: string) {
  return page.locator("div.group").filter({ hasText: text }).last();
}

async function newIsolatedPage(browser: Browser, salt: string) {
  const hash = [...salt].reduce((acc, ch) => (Math.imul(acc, 31) + ch.charCodeAt(0)) >>> 0, 97);
  const ip = `10.${(hash >>> 24) & 255}.${(hash >>> 16) & 255}.${(hash >>> 8) & 255 || 1}`;
  const context = await browser.newContext({ baseURL: BASE_URL });
  await context.setExtraHTTPHeaders({ "x-forwarded-for": ip });
  const page = await context.newPage();
  return { context, page };
}

test.describe("realtime", () => {
  test("two users exchange live messages with presence, typing, delivered and read receipts", async ({ page, browser }) => {
    const alice = await createUser({ prefix: "rtalice", displayName: "Realtime Alice" });
    const bob = await createUser({ prefix: "rtbob", displayName: "Realtime Bob" });
    const convId = await createPrivateConversation(alice.id, bob.id);
    const { context: bobContext, page: bobPage } = await newIsolatedPage(browser, unique("bobctx"));

    try {
      await openWorkspace(page, alice.id);
      await openWorkspace(bobPage, bob.id);
      await page.getByRole("button", { name: new RegExp(bob.displayName) }).first().click();
      await bobPage.getByRole("button", { name: new RegExp(alice.displayName) }).first().click();
      await expect(page.getByPlaceholder("Write a message…")).toBeVisible();
      await expect(bobPage.getByPlaceholder("Write a message…")).toBeVisible();

      // Presence: both see each other online while they have open sockets.
      await expect(page.locator("header p")).toHaveText("online", { timeout: 8000 });
      await expect(bobPage.locator("header p")).toHaveText("online", { timeout: 8000 });

      // Typing indicator is delivered live to the room.
      const text = unique("live message");
      await page.getByPlaceholder("Write a message…").fill(text);
      await expect(bobPage.locator("header p")).toHaveText("typing…", { timeout: 5000 });

      // Send directly with Enter — delivered live without any reload.
      await page.getByPlaceholder("Write a message…").press("Enter");
      await expect(bubble(page, text)).toBeVisible();
      await expect(bubble(bobPage, text)).toBeVisible({ timeout: 5000 });
      await expect(bobPage.getByPlaceholder("Write a message…")).toHaveValue("");

      const sent = await dbMessage(text);
      // Bob's client ACKs delivery and read automatically.
      await waitFor(async () => (await db.messageDeliveryReceipt.count({ where: { messageId: sent.id, userId: bob.id } })) === 1);
      await waitFor(async () => (await db.messageReadReceipt.count({ where: { messageId: sent.id, userId: bob.id } })) === 1);
      // Alice's own bubble reflects the read state (double accent check).
      await expect(bubble(page, text).locator("svg.lucide-check-check.text-accent")).toBeVisible({ timeout: 5000 });

      // Reply flows back live too.
      const reply = unique("reply message");
      await bobPage.getByPlaceholder("Write a message…").fill(reply);
      await bobPage.getByRole("button", { name: "Send", exact: true }).click();
      await expect(bubble(page, reply)).toBeVisible({ timeout: 5000 });
      await expect(bubble(bobPage, reply)).toBeVisible();
      const replyRow = await dbMessage(reply);
      await waitFor(async () => (await db.messageReadReceipt.count({ where: { messageId: replyRow.id, userId: alice.id } })) === 1);
      expect(convId).toBeTruthy();

      // Closing Bob's context triggers an offline presence update for Alice.
      await bobContext.close();
      await expect(page.locator("header p")).toHaveText(`@${bob.username}`, { timeout: 8000 });
    } finally {
      await bobContext.close().catch(() => {});
    }
  });

  test("presence respects online-status privacy for nobody/contacts/everyone", async ({ page, browser }) => {
    const alice = await createUser({ prefix: "prvalice", displayName: "Privacy Alice" });
    const bob = await createUser({ prefix: "prvbob", displayName: "Privacy Bob" });
    await createPrivateConversation(alice.id, bob.id);
    const bobToken = (await sessionFor(bob.id, "Privacy API")).token;
    const { context: bobContext, page: bobPage } = await newIsolatedPage(browser, unique("prvbobctx"));
    try {
      await openWorkspace(page, alice.id);
      await openWorkspace(bobPage, bob.id);
      await page.getByRole("button", { name: new RegExp(bob.displayName) }).first().click();
      await expect(page.locator("header p")).toHaveText("online", { timeout: 8000 });

      // Hidden from everyone.
      await apiAs(bobToken, "PATCH", "/api/settings", { privacy: { onlineStatus: "nobody" } });
      await expect(page.locator("header p")).toHaveText(`@${bob.username}`, { timeout: 8000 });

      // Contacts-only: Alice is not a contact yet.
      await apiAs(bobToken, "PATCH", "/api/settings", { privacy: { onlineStatus: "contacts" } });
      await expect(page.locator("header p")).toHaveText(`@${bob.username}`, { timeout: 8000 });

      // Once Bob adds Alice as a contact, Alice can see him online.
      await addContact(bob.id, alice.id);
      await apiAs(bobToken, "PATCH", "/api/settings", { privacy: { onlineStatus: "contacts" } });
      await expect(page.locator("header p")).toHaveText("online", { timeout: 8000 });

      // Back to everyone.
      await apiAs(bobToken, "PATCH", "/api/settings", { privacy: { onlineStatus: "everyone" } });
      await expect(page.locator("header p")).toHaveText("online", { timeout: 8000 });
    } finally {
      await bobContext.close().catch(() => {});
    }
  });

  test("revoking a session force-closes its live socket and anonymous sockets are rejected", async ({ page, browser }) => {
    const user = await createUser({ prefix: "rtsess", displayName: "Realtime Session" });
    const browserSession = await sessionFor(user.id, "Realtime Browser");
    await page.context().addCookies([
      { name: "nova_session", value: browserSession.token, httpOnly: true, sameSite: "Lax", url: new URL(BASE_URL).origin },
    ]);
    await page.goto("/app");
    await expect(page.getByRole("navigation", { name: "Main navigation" })).toBeVisible();
    await expect(page.getByTitle("Realtime connected")).toBeVisible();

    // Revoke that browser session from another session.
    const otherToken = (await sessionFor(user.id, "Realtime Admin")).token;
    await apiAs(otherToken, "POST", "/api/auth/sessions", { sessionId: browserSession.session.id });

    // The socket is closed by the server and the client does not reconnect after 4001.
    await expect(page.getByTitle("Realtime connecting…")).toBeVisible({ timeout: 8000 });
    await expect(page.getByTitle("Realtime connected")).toHaveCount(0);
    const me = await fetch(`${BASE_URL}/api/auth/me`, { headers: { cookie: `nova_session=${browserSession.token}` } });
    expect(me.status).toBe(401);

    // Unauthenticated WebSocket handshakes are rejected with 4001.
    const anon = await browser.newContext({ baseURL: BASE_URL });
    try {
      const anonPage = await anon.newPage();
      await anonPage.goto("/login");
      const closeCode = await anonPage.evaluate(
        () =>
          new Promise<number>((resolve, reject) => {
            const ws = new WebSocket(`ws://${location.host}/ws`);
            const timer = setTimeout(() => reject(new Error("socket did not close")), 5000);
            ws.onclose = (ev) => {
              clearTimeout(timer);
              resolve(ev.code);
            };
          })
      );
      expect(closeCode).toBe(4001);
    } finally {
      await anon.close();
    }
  });

  test("server rejects room subscriptions and typing for non-members", async ({ page }) => {
    const alice = await createUser({ prefix: "wsalice" });
    const bob = await createUser({ prefix: "wsbob" });
    const carol = await createUser({ prefix: "wscarol" });
    const secretConv = await createPrivateConversation(bob.id, carol.id);
    await openWorkspace(page, alice.id);

    const result = await page.evaluate(
      (conversationId) =>
        new Promise<{ subscribed?: unknown; errors: string[] }>((resolve, reject) => {
          const ws = new WebSocket(`ws://${location.host}/ws`);
          const errors: string[] = [];
          const timer = setTimeout(() => {
            ws.close();
            reject(new Error(`timed out; errors=${errors.join(",")}`));
          }, 6000);
          ws.onopen = () => {
            ws.send(JSON.stringify({ type: "subscribe", conversationId }));
            ws.send(JSON.stringify({ type: "typing", conversationId }));
          };
          ws.onmessage = (ev) => {
            const msg = JSON.parse(ev.data) as { type?: string; code?: string; conversationId?: string };
            if (msg.type === "subscribed") {
              clearTimeout(timer);
              ws.close();
              resolve({ subscribed: msg, errors });
            }
            if (msg.type === "error" && typeof msg.code === "string") {
              errors.push(msg.code);
              if (errors.length >= 2) {
                clearTimeout(timer);
                ws.close();
                resolve({ errors });
              }
            }
          };
          ws.onerror = () => {
            clearTimeout(timer);
            reject(new Error("socket error"));
          };
        }),
      secretConv
    );
    expect(result.subscribed).toBeUndefined();
    expect(result.errors).toContain("not_a_member");
    expect(result.errors.length).toBeGreaterThanOrEqual(2);
  });
});

async function dbMessage(content: string) {
  return waitFor(async () => db.message.findFirst({ where: { content } }));
}
