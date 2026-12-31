import { createECDH } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import {
  test,
  expect,
  createUser,
  createPrivateConversation,
  sendMessageAs,
  loginAs,
  openWorkspace,
  sessionFor,
  db,
  SUPER_ADMIN_EMAIL,
} from "./helpers";

const VIEWPORTS = [320, 360, 375, 390, 430, 768, 1024, 1280, 1440];

async function horizontalOverflow(page: Page) {
  return page.evaluate(() => ({
    doc: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
    inner: window.innerWidth,
  }));
}

async function expectDialogFits(scope: Locator, width: number, height: number, label: string) {
  await expect
    .poll(async () => {
      const box = await scope.boundingBox();
      return box ? box.y + box.height : Number.MAX_SAFE_INTEGER;
    })
    .toBeLessThanOrEqual(height + 1);
  const box = await scope.boundingBox();
  expect(box, `${label} bounds at ${width}px`).not.toBeNull();
  expect(box!.x, `${label} left at ${width}px`).toBeGreaterThanOrEqual(-1);
  expect(box!.x + box!.width, `${label} right at ${width}px`).toBeLessThanOrEqual(width + 1);
}

test.describe("responsive UX matrix", () => {
  test("chat list, conversation and contacts never overflow horizontally from 320px to 1440px", async ({
    page,
  }) => {
    test.setTimeout(300_000);
    const me = await createUser({ prefix: "respme", displayName: "Responsive Owner" });
    const peer = await createUser({ prefix: "resppeer", displayName: "Responsive Peer" });
    const convId = await createPrivateConversation(me.id, peer.id, "Responsive Chat");
    const { token } = await sessionFor(me.id);
    await sendMessageAs(token, convId, `A very long unbroken token ${"x".repeat(140)}`);
    await db.contact.create({
      data: { ownerId: me.id, contactId: peer.id, alias: "Responsive Peer" },
    });
    await loginAs(page, me.id);

    for (const width of VIEWPORTS) {
      const height = width < 768 ? 800 : 900;
      await page.setViewportSize({ width, height });

      // 1. Chat list / home shell
      await page.goto("/app");
      await expect(page.getByLabel("Search messages and people")).toBeVisible();
      let sizes = await horizontalOverflow(page);
      expect(sizes.doc, `list document overflow at ${width}px`).toBeLessThanOrEqual(width + 1);
      expect(sizes.body, `list body overflow at ${width}px`).toBeLessThanOrEqual(width + 1);

      const desktopNav = page.getByRole("navigation", { name: "Main navigation" });
      const quickNav = page.getByRole("navigation", { name: "Quick navigation" });
      if (width < 768) {
        await expect(desktopNav).toBeHidden();
        await expect(quickNav).toBeVisible();
        await expect(quickNav.getByRole("button").first()).toBeVisible();
      } else {
        await expect(desktopNav).toBeVisible();
        await expect(quickNav).toHaveCount(0);
      }

      // 2. Conversation view
      await page.goto(`/app?chat=${convId}`);
      await expect(page.getByPlaceholder(/Write a message/)).toBeVisible();
      await expect(page.locator("header").getByText("Responsive Chat", { exact: true })).toBeVisible();
      await expect(page.getByText(/A very long unbroken token/).last()).toBeVisible();
      sizes = await horizontalOverflow(page);
      expect(sizes.doc, `chat document overflow at ${width}px`).toBeLessThanOrEqual(width + 1);
      expect(sizes.body, `chat body overflow at ${width}px`).toBeLessThanOrEqual(width + 1);

      const back = page.getByRole("button", { name: "Back" });
      if (width < 768) {
        await expect(back).toBeVisible();
      } else {
        await expect(back).toBeHidden();
      }
      const send = page.getByRole("button", { name: "Send", exact: true });
      const composerBox = await page.getByPlaceholder(/Write a message/).boundingBox();
      const sendBox = await send.boundingBox();
      expect(composerBox, `composer visible at ${width}px`).not.toBeNull();
      expect(sendBox, `send button visible at ${width}px`).not.toBeNull();
      expect(sendBox!.x + sendBox!.width).toBeLessThanOrEqual(width + 1);
      expect(composerBox!.x).toBeGreaterThanOrEqual(-1);

      // 2b. Scheduling dialog / bottom sheet
      const composer = page.getByPlaceholder(/Write a message/);
      await composer.fill("responsive schedule draft");
      if (width < 1024) {
        await page.getByRole("button", { name: "More message options" }).click();
        const options = page.getByRole("dialog", { name: "Message options" });
        await expect(options).toBeVisible();
        await options.getByRole("button", { name: /Schedule message/ }).click();
      } else {
        await composer.hover();
        await page.getByRole("button", { name: "Schedule message", exact: true }).click();
      }
      const scheduleDialog = page.getByRole("dialog", { name: "Schedule message" });
      await expect(scheduleDialog).toBeVisible();
      await expectDialogFits(scheduleDialog, width, height, "schedule dialog");
      sizes = await horizontalOverflow(page);
      expect(sizes.doc, `schedule dialog overflow at ${width}px`).toBeLessThanOrEqual(width + 1);
      await scheduleDialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(scheduleDialog).toHaveCount(0);

      // 3. Contacts dialog + nested add contact dialog
      await page.goto("/app?open=contacts");
      const dialog = page.getByRole("dialog", { name: "Contacts" });
      await expect(dialog).toBeVisible();
      sizes = await horizontalOverflow(page);
      expect(sizes.doc, `contacts document overflow at ${width}px`).toBeLessThanOrEqual(width + 1);
      expect(sizes.body, `contacts body overflow at ${width}px`).toBeLessThanOrEqual(width + 1);
      await expect
        .poll(async () => {
          const box = await dialog.boundingBox();
          return box ? box.y + box.height : Number.MAX_SAFE_INTEGER;
        })
        .toBeLessThanOrEqual(height + 1);
      const dialogBox = await dialog.boundingBox();
      expect(dialogBox, `contacts dialog bounds at ${width}px`).not.toBeNull();
      expect(dialogBox!.x).toBeGreaterThanOrEqual(-1);
      expect(dialogBox!.x + dialogBox!.width).toBeLessThanOrEqual(width + 1);

      const row = dialog.getByTestId("contact-row").filter({ hasText: "Responsive Peer" });
      await expect(row).toBeVisible();
      const rowBox = await row.boundingBox();
      expect(rowBox!.x + rowBox!.width).toBeLessThanOrEqual(width + 1);

      await dialog.getByRole("button", { name: "Add Contact" }).click();
      const addDialog = page.getByRole("dialog", { name: "Add contact" });
      await expect(addDialog).toBeVisible();
      await expect
        .poll(async () => {
          const box = await addDialog.boundingBox();
          return box ? box.y + box.height : Number.MAX_SAFE_INTEGER;
        })
        .toBeLessThanOrEqual(height + 1);
      const addBox = await addDialog.boundingBox();
      expect(addBox, `add contact bounds at ${width}px`).not.toBeNull();
      expect(addBox!.x).toBeGreaterThanOrEqual(-1);
      expect(addBox!.x + addBox!.width).toBeLessThanOrEqual(width + 1);
      sizes = await horizontalOverflow(page);
      expect(sizes.doc, `add contact overflow at ${width}px`).toBeLessThanOrEqual(width + 1);
      await addDialog.getByRole("button", { name: "Cancel" }).click();
      await expect(addDialog).toHaveCount(0);

      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(dialog).toHaveCount(0);
    }
  });

  test("admin console, admin message modal and settings fit every breakpoint", async ({ page }) => {
    test.setTimeout(300_000);
    const admin = await db.user.findUniqueOrThrow({ where: { email: SUPER_ADMIN_EMAIL } });
    const target = await createUser({ prefix: "respadmin", displayName: "Responsive Target" });
    await openWorkspace(page, admin.id);

    for (const width of VIEWPORTS) {
      const height = width < 768 ? 800 : 900;
      await page.setViewportSize({ width, height });
      await page.goto("/app");
      await expect(page.getByLabel("Search messages and people")).toBeVisible();

      if (width < 768) {
        await page
          .getByRole("navigation", { name: "Quick navigation" })
          .getByRole("button", { name: "More", exact: true })
          .click();
        const browse = page.getByRole("dialog", { name: "Browse Nova" });
        await expect(browse).toBeVisible();
        await browse.getByRole("button", { name: "Admin", exact: true }).click();
      } else {
        await page
          .getByRole("navigation", { name: "Main navigation" })
          .getByRole("button", { name: "Admin", exact: true })
          .click();
      }
      await expect(page.getByRole("heading", { name: "Admin console" })).toBeVisible();
      let sizes = await horizontalOverflow(page);
      expect(sizes.doc, `admin overflow at ${width}px`).toBeLessThanOrEqual(width + 1);

      await page.getByRole("tab", { name: "Users" }).click();
      await page.getByLabel("Search users").fill(target.username);
      const row = page.locator("tbody tr", { hasText: target.username });
      await expect(row).toBeVisible();
      await row.getByRole("button", { name: "Send message" }).click();
      const sendDialog = page.getByRole("dialog", { name: `Send message to ${target.displayName}` });
      await expect(sendDialog).toBeVisible();
      await expectDialogFits(sendDialog, width, height, "admin message dialog");
      sizes = await horizontalOverflow(page);
      expect(sizes.doc, `admin message dialog overflow at ${width}px`).toBeLessThanOrEqual(width + 1);
      await sendDialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(sendDialog).toHaveCount(0);

      await page.goto("/app?open=settings");
      await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
      sizes = await horizontalOverflow(page);
      expect(sizes.doc, `settings overflow at ${width}px`).toBeLessThanOrEqual(width + 1);
      await page.getByRole("tab", { name: "Notifications" }).click();
      await expect(page.getByText("Push notifications on this device")).toBeVisible();
      sizes = await horizontalOverflow(page);
      expect(sizes.doc, `settings notifications overflow at ${width}px`).toBeLessThanOrEqual(width + 1);
    }
  });

  test("mobile composer exposes contextual actions through a bottom sheet", async ({ page }) => {
    const me = await createUser({ prefix: "respcomp", displayName: "Composer Owner" });
    const peer = await createUser({ prefix: "respp", displayName: "Composer Peer" });
    const convId = await createPrivateConversation(me.id, peer.id, "Mobile Composer");
    await loginAs(page, me.id);
    await page.setViewportSize({ width: 360, height: 780 });
    await page.goto(`/app?chat=${convId}`);
    await expect(page.getByPlaceholder(/Write a message/)).toBeVisible();

    // Primary controls remain visible; secondary actions live behind More.
    await expect(page.getByRole("button", { name: "Attach file" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "More message options" })).toBeVisible();
    await page.getByPlaceholder(/Write a message/).fill("Draft for sheet");

    await page.getByRole("button", { name: "More message options" }).click();
    const sheet = page.getByRole("dialog", { name: "Message options" });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole("button", { name: /Schedule message/ })).toBeEnabled();
    await expect(sheet.getByRole("button", { name: /Send silently/ })).toBeVisible();
    await expectDialogFits(sheet, 360, 780, "message options sheet");

    // Escape closes the sheet and leaves the draft intact.
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(page.getByPlaceholder(/Write a message/)).toHaveValue("Draft for sheet");
  });

  test("install and push pre-permission dialogs fit every breakpoint", async ({ page }) => {
    test.setTimeout(300_000);
    const user = await createUser({ prefix: "respmodal", displayName: "Responsive Modal User" });
    const ecdh = createECDH("prime256v1");
    ecdh.generateKeys();
    const vapidPublicKey = ecdh.getPublicKey().toString("base64url");
    await page.route("**/api/push/public-key", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ configured: true, publicKey: vapidPublicKey }),
      })
    );
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "userAgent", {
        configurable: true,
        get: () =>
          "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
      });
      Object.defineProperty(navigator, "platform", { configurable: true, get: () => "iPhone" });
      Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, get: () => 5 });
      Object.defineProperty(Notification, "permission", { configurable: true, get: () => "default" });
    });
    await page.clock.install();
    await loginAs(page, user.id);

    for (let i = 0; i < VIEWPORTS.length; i += 1) {
      const width = VIEWPORTS[i]!;
      const height = width < 768 ? 800 : 900;
      await page.setViewportSize({ width, height });
      if (i > 0) {
        await page.evaluate(() => {
          localStorage.removeItem("nova.pwa.install.v1");
          localStorage.removeItem("nova.push.prompt.v1");
        });
        await page.reload();
      } else {
        await page.goto("/app");
      }
      await expect(page.getByLabel("Search messages and people")).toBeVisible();
      await page.waitForLoadState("networkidle");
      await page.clock.fastForward(13_000);

      const install = page.getByRole("dialog", { name: "Install Nova app" });
      await expect(install).toBeVisible();
      await expectDialogFits(install, width, height, "install dialog");
      let sizes = await horizontalOverflow(page);
      expect(sizes.doc, `install dialog overflow at ${width}px`).toBeLessThanOrEqual(width + 1);
      await install.getByRole("button", { name: "Maybe later" }).click();
      await expect(install).toHaveCount(0);

      await page.clock.fastForward(6_000);
      const push = page.getByRole("dialog", { name: "Stay connected with Nova" });
      await expect(push).toBeVisible();
      await expectDialogFits(push, width, height, "push dialog");
      sizes = await horizontalOverflow(page);
      expect(sizes.doc, `push dialog overflow at ${width}px`).toBeLessThanOrEqual(width + 1);
      await push.getByRole("button", { name: "Maybe later" }).click();
      await expect(push).toHaveCount(0);
    }
  });
});

test.describe("PWA assets", () => {
  test("manifest, icons, service worker and offline fallback are served", async ({ page, request }) => {
    const manifestRes = await request.get("/manifest.webmanifest");
    expect(manifestRes.status()).toBe(200);
    expect(manifestRes.headers()["content-type"]).toContain("application/manifest+json");
    const manifest = (await manifestRes.json()) as {
      name: string;
      short_name: string;
      display: string;
      start_url: string;
      theme_color: string;
      icons: Array<{ src: string; sizes: string; purpose?: string }>;
    };
    expect(manifest.name).toBe("Nova Messenger");
    expect(manifest.short_name).toBe("Nova");
    expect(manifest.display).toBe("standalone");
    expect(manifest.start_url).toBe("/app");
    expect(manifest.theme_color).toBe("#4f46e5");
    expect(manifest.icons.some((i) => i.sizes === "192x192")).toBe(true);
    expect(manifest.icons.some((i) => i.sizes === "512x512" && i.purpose === "any")).toBe(true);
    expect(manifest.icons.some((i) => i.purpose === "maskable")).toBe(true);

    for (const icon of manifest.icons) {
      const res = await request.get(icon.src);
      expect(res.status(), `${icon.src} served`).toBe(200);
      expect(res.headers()["content-type"]).toContain("image/png");
    }

    const swRes = await request.get("/sw.js");
    expect(swRes.status()).toBe(200);
    expect(swRes.headers()["cache-control"]).toContain("no-cache");
    expect(swRes.headers()["service-worker-allowed"]).toBe("/");
    const swText = await swRes.text();
    expect(swText).toContain('addEventListener("install"');
    expect(swText).toContain('addEventListener("push"');
    expect(swText).toContain('addEventListener("notificationclick"');
    expect(swText).toContain('addEventListener("pushsubscriptionchange"');
    expect(swText).toContain("/offline.html");

    const offline = await request.get("/offline.html");
    expect(offline.status()).toBe(200);
    expect(await offline.text()).toContain("Nova");

    // Auth routes keep their CSP / permissions policy headers.
    const loginRes = await request.get("/login");
    expect(loginRes.headers()["content-security-policy"]).toContain("default-src 'self'");
    expect(loginRes.headers()["permissions-policy"]).toContain("notifications=(self)");

    // The page links the manifest, theme color, and registers exactly one SW.
    const user = await createUser({ prefix: "pwaasset", displayName: "Asset User" });
    await loginAs(page, user.id);
    await page.goto("/app");
    await expect(page.getByLabel("Search messages and people")).toBeVisible();
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute("href", "/manifest.webmanifest");
    const registrations = await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      const regs = await navigator.serviceWorker.getRegistrations();
      return regs.map((r) => new URL(r.scope).pathname);
    });
    expect(registrations).toEqual(["/"]);
  });
});
