import { createECDH } from "node:crypto";
import type { Page } from "@playwright/test";
import {
  test,
  expect,
  createUser,
  createPrivateConversation,
  loginAs,
  openWorkspace,
  db,
} from "./helpers";

function testVapidPublicKey(): string {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return ecdh.getPublicKey().toString("base64url");
}

const PUSH_PUBLIC_KEY = testVapidPublicKey();

async function mockPublicKey(page: Page) {
  await page.route("**/api/push/public-key", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ configured: true, publicKey: PUSH_PUBLIC_KEY }),
    })
  );
}

interface InstallPromptWindow extends Window {
  __novaPromptCalls?: number;
}

async function dispatchInstallPrompt(page: Page, outcome: "accepted" | "dismissed" = "accepted") {
  await page.evaluate((choice) => {
    const w = window as InstallPromptWindow;
    w.__novaPromptCalls = 0;
    const event = new Event("beforeinstallprompt", { cancelable: true });
    Object.assign(event, {
      prompt: async () => {
        w.__novaPromptCalls = (w.__novaPromptCalls ?? 0) + 1;
      },
      userChoice: Promise.resolve({ outcome: choice, platform: "web" }),
    });
    window.dispatchEvent(event);
  }, outcome);
}

interface PushMockWindow extends Window {
  __novaPerm?: string;
  __novaPushRequests?: number;
  __fakePushSub?: unknown;
}

async function installPushMocks(
  page: Page,
  opts: { permission: "default" | "denied" | "granted"; grantResult: "denied" | "granted" }
) {
  await page.addInitScript((cfg: { permission: string; grantResult: string }) => {
    const w = window as PushMockWindow;
    w.__novaPerm = cfg.permission;
    w.__novaPushRequests = 0;
    w.__fakePushSub = null;

    Object.defineProperty(Notification, "permission", {
      configurable: true,
      get: () => w.__novaPerm ?? "default",
    });
    Object.defineProperty(Notification, "requestPermission", {
      configurable: true,
      value: () => {
        w.__novaPushRequests = (w.__novaPushRequests ?? 0) + 1;
        w.__novaPerm = cfg.grantResult;
        return Promise.resolve(cfg.grantResult);
      },
    });

    function randomB64Url(bytes: number): string {
      const arr = new Uint8Array(bytes);
      crypto.getRandomValues(arr);
      let bin = "";
      for (const b of arr) bin += String.fromCharCode(b);
      return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    }

    const manager = {
      getSubscription: async () => w.__fakePushSub ?? null,
      subscribe: async () => {
        if (w.__fakePushSub) return w.__fakePushSub;
        const p256Bytes = new Uint8Array(65);
        p256Bytes[0] = 4;
        crypto.getRandomValues(p256Bytes.subarray(1));
        let p256Bin = "";
        for (const b of p256Bytes) p256Bin += String.fromCharCode(b);
        const p256dh = btoa(p256Bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
        const endpoint = `https://push.example.test/e2e/${randomB64Url(12)}`;
        const auth = randomB64Url(16);
        const sub = {
          endpoint,
          expirationTime: null,
          options: {},
          toJSON: () => ({ endpoint, expirationTime: null, keys: { p256dh, auth } }),
          unsubscribe: async () => {
            w.__fakePushSub = null;
            return true;
          },
        };
        w.__fakePushSub = sub;
        return sub;
      },
    };
    Object.defineProperty(ServiceWorkerRegistration.prototype, "pushManager", {
      configurable: true,
      get: () => manager,
    });
  }, opts);
}

test.describe("PWA install popup lifecycle", () => {
  test("waits for the first-load delay, honors the 5-day cooldown and permanently stops after install", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const user = await createUser({ prefix: "pwainst", displayName: "PWA Installer" });
    await page.clock.install();
    await loginAs(page, user.id);
    await page.goto("/app");
    await expect(page.getByLabel("Search messages and people")).toBeVisible();

    const dialog = page.getByRole("dialog", { name: "Install Nova app" });
    await dispatchInstallPrompt(page);

    // Never on immediate first load.
    await page.clock.fastForward(5_000);
    await expect(dialog).toHaveCount(0);
    await page.clock.fastForward(8_000);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("heading", { name: "Get the full Nova experience" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Install app" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Maybe later" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Close install prompt" })).toBeVisible();

    // "Maybe later" writes a device-local 5-day cooldown.
    await dialog.getByRole("button", { name: "Maybe later" }).click();
    await expect(dialog).toHaveCount(0);
    const dismissed = await page.evaluate(() => {
      const raw = JSON.parse(localStorage.getItem("nova.pwa.install.v1") ?? "{}") as { dismissedAt?: number };
      return typeof raw.dismissedAt === "number";
    });
    expect(dismissed).toBe(true);

    // Still suppressed during cooldown after a reload.
    await page.reload();
    await expect(page.getByLabel("Search messages and people")).toBeVisible();
    await dispatchInstallPrompt(page);
    await page.clock.fastForward(15_000);
    await expect(dialog).toHaveCount(0);

    // After the cooldown expires the popup is allowed again.
    await page.evaluate(() => {
      const key = "nova.pwa.install.v1";
      const cur = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, unknown>;
      cur.dismissedAt = Date.now() - 6 * 24 * 60 * 60 * 1000;
      localStorage.setItem(key, JSON.stringify(cur));
    });
    await page.reload();
    await expect(page.getByLabel("Search messages and people")).toBeVisible();
    await dispatchInstallPrompt(page);
    await page.clock.fastForward(15_000);
    await expect(dialog).toBeVisible();

    // Install app invokes the deferred prompt and permanently stops the popup.
    await dialog.getByRole("button", { name: "Install app" }).click();
    await expect(dialog).toHaveCount(0);
    expect(await page.evaluate(() => (window as InstallPromptWindow).__novaPromptCalls)).toBe(1);
    const stored = await page.evaluate(() =>
      JSON.parse(localStorage.getItem("nova.pwa.install.v1") ?? "{}") as { installed?: boolean }
    );
    expect(stored.installed).toBe(true);

    await page.reload();
    await expect(page.getByLabel("Search messages and people")).toBeVisible();
    await dispatchInstallPrompt(page);
    await page.clock.fastForward(15_000);
    await expect(dialog).toHaveCount(0);
  });

  test("never appears while a conversation is active", async ({ page }) => {
    const me = await createUser({ prefix: "pwaconv", displayName: "PWA Conversation Owner" });
    const peer = await createUser({ prefix: "pwaconvp", displayName: "PWA Conversation Peer" });
    const convId = await createPrivateConversation(me.id, peer.id, "PWA Chat");
    await page.clock.install();
    await loginAs(page, me.id);
    await page.goto(`/app?chat=${convId}`);
    await expect(page.getByPlaceholder(/Write a message/)).toBeVisible();
    const dialog = page.getByRole("dialog", { name: "Install Nova app" });
    await dispatchInstallPrompt(page);
    await page.clock.fastForward(15_000);
    await expect(dialog).toHaveCount(0);

    await page.goto("/app");
    await expect(page.getByLabel("Search messages and people")).toBeVisible();
    await dispatchInstallPrompt(page);
    await page.clock.fastForward(15_000);
    await expect(dialog).toBeVisible();
  });

  test("iOS Safari shows manual Add to Home Screen instructions instead of an install button", async ({
    page,
  }) => {
    const user = await createUser({ prefix: "pwaio", displayName: "PWA iOS User" });
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "userAgent", {
        configurable: true,
        get: () =>
          "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
      });
      Object.defineProperty(navigator, "platform", { configurable: true, get: () => "iPhone" });
      Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, get: () => 5 });
    });
    await page.clock.install();
    await loginAs(page, user.id);
    await page.goto("/app");
    await expect(page.getByLabel("Search messages and people")).toBeVisible();
    await page.clock.fastForward(13_000);

    const dialog = page.getByRole("dialog", { name: "Install Nova app" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText("Install Nova on your iPhone or iPad")).toBeVisible();
    await expect(dialog).toContainText("Add to Home Screen");
    await expect(dialog.getByRole("button", { name: "Install app" })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Maybe later" }).click();
    await expect(dialog).toHaveCount(0);
  });
});

test.describe("Web Push pre-permission and device registration", () => {
  test("never auto-prompts when push is not configured on the server", async ({ page }) => {
    const user = await createUser({ prefix: "pushoff", displayName: "Push Offline User" });
    await page.clock.install();
    await loginAs(page, user.id);
    await page.goto("/app");
    await expect(page.getByLabel("Search messages and people")).toBeVisible();

    const keyRes = await page.request.get("/api/push/public-key");
    expect(keyRes.status()).toBe(200);
    expect(await keyRes.json()).toEqual({ configured: false, publicKey: null });

    await page.clock.fastForward(25_000);
    await expect(page.getByRole("dialog", { name: "Stay connected with Nova" })).toHaveCount(0);
  });

  test("configured prompt explains first, waits for explicit click, respects 7-day cooldown and denial", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const user = await createUser({ prefix: "pushprompt", displayName: "Push Prompt User" });
    await mockPublicKey(page);
    await installPushMocks(page, { permission: "default", grantResult: "denied" });
    await page.clock.install();
    await loginAs(page, user.id);
    const pushConfigLoaded = page.waitForResponse("**/api/push/public-key");
    await page.goto("/app");
    await expect(page.getByLabel("Search messages and people")).toBeVisible();
    await pushConfigLoaded;
    // Let React process the config response and register its fake-clock timer before advancing time.
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(150);

    const dialog = page.getByRole("dialog", { name: "Stay connected with Nova" });
    const requests = () => page.evaluate(() => (window as PushMockWindow).__novaPushRequests ?? 0);

    await page.clock.fastForward(17_000);
    await expect(dialog).toHaveCount(0);
    await page.clock.fastForward(2_000);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("heading", { name: "Stay connected with Nova" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Enable notifications" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Maybe later" })).toBeVisible();
    // Merely showing the pre-permission dialog must not ask the browser.
    expect(await requests()).toBe(0);

    // Maybe later -> 7-day cooldown, no auto-repeat.
    await dialog.getByRole("button", { name: "Maybe later" }).click();
    await expect(dialog).toHaveCount(0);
    const stored = await page.evaluate(() =>
      JSON.parse(localStorage.getItem("nova.push.prompt.v1") ?? "{}") as { dismissedAt?: number }
    );
    expect(typeof stored.dismissedAt).toBe("number");

    const cooldownConfig = page.waitForResponse("**/api/push/public-key");
    await page.reload();
    await expect(page.getByLabel("Search messages and people")).toBeVisible();
    await cooldownConfig;
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(150);
    await page.clock.fastForward(20_000);
    await expect(dialog).toHaveCount(0);

    // After cooldown expires the prompt can appear again; explicit click requests permission.
    await page.evaluate(() => {
      const key = "nova.push.prompt.v1";
      const cur = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, unknown>;
      cur.dismissedAt = Date.now() - 8 * 24 * 60 * 60 * 1000;
      localStorage.setItem(key, JSON.stringify(cur));
    });
    const afterCooldownConfig = page.waitForResponse("**/api/push/public-key");
    await page.reload();
    await expect(page.getByLabel("Search messages and people")).toBeVisible();
    await afterCooldownConfig;
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(150);
    await page.clock.fastForward(20_000);
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Enable notifications" }).click();
    await expect(dialog.getByText("Notifications are blocked for Nova in this browser.")).toBeVisible();
    await expect(dialog.getByText("How to turn notifications back on")).toBeVisible();
    await expect(dialog).toContainText("We won't ask again automatically on this device.");
    expect(await requests()).toBe(1);
    const denied = await page.evaluate(() =>
      JSON.parse(localStorage.getItem("nova.push.prompt.v1") ?? "{}") as {
        permanentlyDismissed?: boolean;
        deniedAt?: number;
      }
    );
    expect(denied.permanentlyDismissed).toBe(true);
    expect(typeof denied.deniedAt).toBe("number");

    await dialog.getByRole("button", { name: "Close" }).last().click();
    await expect(dialog).toHaveCount(0);

    // Even if the browser permission were back to default, the device-local denial stops auto prompts.
    await page.reload();
    await expect(page.getByLabel("Search messages and people")).toBeVisible();
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(150);
    await page.clock.fastForward(20_000);
    await expect(dialog).toHaveCount(0);
  });

  test("explicit Enable notifications registers this device, syncs preferences and can be turned off", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const user = await createUser({ prefix: "pushgrant", displayName: "Push Grant User" });
    await mockPublicKey(page);
    await installPushMocks(page, { permission: "default", grantResult: "granted" });
    await openWorkspace(page, user.id);
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("button", { name: "Settings", exact: true })
      .click();
    await page.getByRole("tab", { name: "Notifications" }).click();

    const requests = () => page.evaluate(() => (window as PushMockWindow).__novaPushRequests ?? 0);
    const notifOf = async () => {
      const row = await db.user.findUniqueOrThrow({ where: { id: user.id }, select: { notifJson: true } });
      return (row.notifJson ?? {}) as Record<string, unknown>;
    };

    const toggle = page.getByRole("switch", { name: "Browser notifications" });
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await expect(page.getByText("Push notifications on this device")).toBeVisible();

    // Opening the prompt does not request browser permission.
    await page.getByRole("button", { name: "Enable notifications" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Stay connected with Nova" });
    await expect(dialog).toBeVisible();
    expect(await requests()).toBe(0);

    await dialog.getByRole("button", { name: "Enable notifications" }).click();
    await expect(dialog).toHaveCount(0);
    expect(await requests()).toBe(1);

    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await expect(page.getByText("Registered devices (1)")).toBeVisible();
    await expect(page.getByText(/· this device/)).toBeVisible();
    await expect.poll(async () => (await notifOf()).pushEnabled).toBe(true);

    const subs = await db.pushSubscription.findMany({ where: { userId: user.id } });
    expect(subs).toHaveLength(1);
    expect(subs[0]!.endpoint).toMatch(/^https:\/\/push\.example\.test\/e2e\//);
    expect(subs[0]!.browser).toBe("chrome");
    expect(subs[0]!.platform).toBe("desktop");

    // Category / sound / preview / quiet-hours preferences persist server-side.
    const dm = page.getByRole("switch", { name: "Direct messages" });
    await dm.click();
    await expect.poll(async () => (await notifOf()).pushMessages).toBe(false);
    const sound = page.getByRole("switch", { name: "Notification sound" });
    await sound.click();
    await expect.poll(async () => (await notifOf()).pushSound).toBe(false);
    const preview = page.getByRole("switch", { name: "Show private chat previews" });
    await preview.click();
    await expect.poll(async () => (await notifOf()).pushPrivatePreview).toBe(true);
    const dnd = page.getByRole("switch", { name: "Do not disturb" });
    await dnd.click();
    await expect.poll(async () => (await notifOf()).dndEnabled).toBe(true);
    const dndStart = page.getByLabel("Quiet hours start");
    await expect(dndStart).toBeVisible();
    await dndStart.fill("21:30");
    await dndStart.blur();
    await expect.poll(async () => (await notifOf()).dndStart).toBe("21:30");

    // Turning off removes the device subscription and updates the account pref.
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await expect.poll(async () => db.pushSubscription.count({ where: { userId: user.id } })).toBe(0);
    await expect.poll(async () => (await notifOf()).pushEnabled).toBe(false);
  });
});
