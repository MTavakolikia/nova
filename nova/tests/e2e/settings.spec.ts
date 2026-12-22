import { readFileSync } from "node:fs";
import {
  test,
  expect,
  createUser,
  openWorkspace,
  waitForEmail,
  linkFromEmail,
  sessionFor,
  db,
  waitFor,
  unique,
  TINY_PNG,
} from "./helpers";

function openSettings(page: import("@playwright/test").Page) {
  return page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", { name: "Settings" }).click();
}

test.describe("settings", () => {
  test("profile edits, avatar upload and verification email resend", async ({ page }) => {
    const user = await createUser({
      prefix: "setprof",
      displayName: "Profile Before",
      emailVerified: false,
    });
    await openWorkspace(page, user.id);
    await openSettings(page);
    await expect(page.getByRole("tablist")).toBeVisible();
    await expect(page.getByText("Email not verified")).toBeVisible();

    await page.getByRole("button", { name: "Resend verification email" }).click();
    await expect(page.getByRole("status")).toContainText("Verification email sent");
    const email = await waitForEmail(user.email, "/verify-email");
    expect(email.subject.toLowerCase()).toContain("verify");
    const verifyLink = linkFromEmail(email, "/verify-email");
    expect(verifyLink.searchParams.get("token")).toBeTruthy();

    const newName = "Profile After";
    const newUsername = unique("profu").replace(/[^a-z0-9_]/g, "").slice(0, 30);
    await page.getByLabel("Display name").fill(newName);
    await page.getByLabel("Username").fill(newUsername);
    await page.getByLabel("Bio").fill("Updated bio text");
    await page.getByLabel("Status").fill("Shipping Nova");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("button", { name: "Saved", exact: true })).toBeVisible();

    await expect
      .poll(async () => {
        const row = await db.user.findUnique({ where: { id: user.id } });
        return row && {
          displayName: row.displayName,
          username: row.username,
          bio: row.bio,
          statusText: row.statusText,
        };
      })
      .toEqual({
        displayName: newName,
        username: newUsername,
        bio: "Updated bio text",
        statusText: "Shipping Nova",
      });

    await page.locator('input[type="file"]').setInputFiles({
      name: "avatar.png",
      mimeType: "image/png",
      buffer: TINY_PNG,
    });
    const avatar = page.locator("section img").first();
    await expect(avatar).toBeVisible({ timeout: 10_000 });
    const src = await avatar.getAttribute("src");
    expect(src).toMatch(/^\/api\/files\//);
    const fileRes = await page.request.get(src!);
    expect(fileRes.status()).toBe(200);
    expect(fileRes.headers()["content-type"]).toContain("image/png");
    await expect
      .poll(async () => (await db.user.findUnique({ where: { id: user.id } }))?.avatarFileId ?? null, { timeout: 5000 })
      .not.toBeNull();
  });

  test("privacy and notification preferences persist and personal data can be exported", async ({ page }) => {
    const user = await createUser({ prefix: "setpriv", displayName: "Privacy Owner" });
    await openWorkspace(page, user.id);
    await openSettings(page);
    await page.getByRole("tab", { name: "Privacy" }).click();

    const privacyOf = async () => {
      const row = await db.user.findUniqueOrThrow({ where: { id: user.id }, select: { privacyJson: true } });
      return JSON.parse(row.privacyJson || "{}") as Record<string, unknown>;
    };

    await page.getByLabel("Who can see my last seen").selectOption("contacts");
    await expect.poll(async () => (await privacyOf()).lastSeen).toBe("contacts");
    await page.getByLabel("Who can see my online status").selectOption("nobody");
    await expect.poll(async () => (await privacyOf()).onlineStatus).toBe("nobody");
    await page.getByLabel("Who can see my profile photo").selectOption("contacts");
    await expect.poll(async () => (await privacyOf()).profilePhoto).toBe("contacts");

    const readReceipts = page.getByRole("switch", { name: "Send read receipts" });
    await expect(readReceipts).toHaveAttribute("aria-checked", "true");
    await readReceipts.click();
    await expect(readReceipts).toHaveAttribute("aria-checked", "false");
    await expect.poll(async () => (await privacyOf()).readReceipts).toBe(false);

    // Export downloads a JSON snapshot containing the caller's own data.
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Export my data" }).click(),
    ]);
    expect(download.suggestedFilename()).toBe("nova-data-export.json");
    const downloadPath = await download.path();
    expect(downloadPath).toBeTruthy();
    const exported = JSON.parse(readFileSync(downloadPath!, "utf8")) as {
      user: { id: string; username: string };
      exportedAt: string;
    };
    expect(exported.user.id).toBe(user.id);
    expect(exported.user.username).toBe(user.username);
    expect(new Date(exported.exportedAt).getTime()).toBeGreaterThan(0);
    expect(await db.auditLog.count({ where: { userId: user.id, action: "DATA_EXPORT" } })).toBe(1);

    // Notification preferences.
    await page.getByRole("tab", { name: "Notifications" }).click();
    const notifOf = async () => {
      const row = await db.user.findUniqueOrThrow({ where: { id: user.id }, select: { notifJson: true } });
      return JSON.parse(row.notifJson || "{}") as Record<string, unknown>;
    };
    const preview = page.getByRole("switch", { name: "Message preview in notifications" });
    await expect(preview).toHaveAttribute("aria-checked", "false");
    await preview.click();
    await expect(preview).toHaveAttribute("aria-checked", "true");
    await expect.poll(async () => (await notifOf()).previewMessages).toBe(true);

    const inApp = page.getByRole("switch", { name: "In-app messages" });
    await expect(inApp).toHaveAttribute("aria-checked", "true");
    await inApp.click();
    await expect(inApp).toHaveAttribute("aria-checked", "false");
    await expect.poll(async () => (await notifOf()).inAppMessages).toBe(false);
  });

  test("appearance theme and Persian RTL locale persist across reloads", async ({ page }) => {
    const user = await createUser({ prefix: "setlook", displayName: "Look Owner" });
    await openWorkspace(page, user.id);
    await openSettings(page);
    await page.getByRole("tab", { name: "Appearance" }).click();

    await page.getByRole("button", { name: "Dark", exact: true }).click();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.classList.contains("dark")))
      .toBe(true);
    await expect
      .poll(async () => {
        const row = await db.user.findUniqueOrThrow({ where: { id: user.id }, select: { prefsJson: true } });
        return (JSON.parse(row.prefsJson || "{}") as Record<string, unknown>).theme;
      })
      .toBe("dark");

    await page.reload();
    await expect(page.getByRole("navigation", { name: "Main navigation" })).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.classList.contains("dark")))
      .toBe(true);

    // Switch language to Persian (second language button) and verify RTL.
    await openSettings(page);
    await page.getByRole("tab", { name: "Appearance" }).click();
    const languageRow = page.getByRole("heading", { name: "Language", exact: true }).locator("..");
    const languageButtons = languageRow.getByRole("button");
    await expect(languageButtons).toHaveCount(2);
    await languageButtons.nth(1).click();
    await expect
      .poll(() =>
        page.evaluate(() => ({
          dir: document.documentElement.dir,
          lang: document.documentElement.lang,
        }))
      )
      .toEqual({ dir: "rtl", lang: "fa" });
    await expect
      .poll(async () => {
        const row = await db.user.findUniqueOrThrow({ where: { id: user.id }, select: { prefsJson: true } });
        return (JSON.parse(row.prefsJson || "{}") as Record<string, unknown>).locale;
      })
      .toBe("fa");

    await page.reload();
    await expect(page.getByRole("navigation", { name: "Main navigation" })).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.dir))
      .toBe("rtl");
    expect(await page.evaluate(() => document.documentElement.lang)).toBe("fa");
  });

  test("security tab revokes individual and all other sessions", async ({ page }) => {
    const user = await createUser({ prefix: "setsess", displayName: "Session Owner" });
    const other = await sessionFor(user.id, "Other Device");
    const third = await sessionFor(user.id, "Third Device");
    await openWorkspace(page, user.id);
    await openSettings(page);
    await page.getByRole("tab", { name: "Security" }).click();

    await expect(page.getByText("Other Device")).toBeVisible();
    await expect(page.getByText("Third Device")).toBeVisible();

    const otherRow = page.locator("div.flex.items-center.justify-between").filter({ hasText: "Other Device" });
    await otherRow.getByRole("button", { name: "Revoke", exact: true }).click();
    await expect(page.getByText("Other Device")).toHaveCount(0);
    await expect
      .poll(async () => (await db.session.findUniqueOrThrow({ where: { id: other.session.id } })).revokedAt)
      .not.toBeNull();

    await page.getByRole("button", { name: "Revoke all other sessions" }).click();
    await expect(page.getByText("Third Device")).toHaveCount(0);
    await expect
      .poll(async () => (await db.session.findUniqueOrThrow({ where: { id: third.session.id } })).revokedAt)
      .not.toBeNull();
    const active = await db.session.findMany({ where: { userId: user.id, revokedAt: null } });
    expect(active).toHaveLength(1);
  });

  test("delete account validates confirmation and password then anonymizes the account", async ({ page }) => {
    const user = await createUser({ prefix: "setdel", displayName: "Delete Owner" });
    await openWorkspace(page, user.id);
    await openSettings(page);
    await page.getByRole("tab", { name: "Security" }).click();

    const confirmInput = page.getByLabel("Type DELETE to confirm");
    const passwordInput = page.getByLabel("Password", { exact: true });
    const deleteBtn = page.getByRole("button", { name: "Delete account", exact: true });
    const errorText = page.locator('p[role="alert"]');

    await confirmInput.fill("delete");
    await passwordInput.fill(user.password);
    await deleteBtn.click();
    await expect(errorText).toHaveText("Type DELETE to confirm");
    expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).deletedAt).toBeNull();

    await confirmInput.fill("DELETE");
    await passwordInput.fill("definitely-wrong-password");
    await deleteBtn.click();
    await expect(errorText).toHaveText("Invalid password");
    expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).deletedAt).toBeNull();

    await passwordInput.fill(user.password);
    await deleteBtn.click();
    await expect(page).toHaveURL(/\/login$/, { timeout: 15_000 });
    const deleted = await waitFor(async () => {
      const row = await db.user.findUnique({ where: { id: user.id } });
      return row?.deletedAt ? row : null;
    });
    expect(deleted.deletedAt).not.toBeNull();
    expect(deleted.passwordHash).toBeNull();
    expect(deleted.username.startsWith("deleted_")).toBe(true);
    expect(deleted.email).toContain("@nova.invalid");
    expect(await db.session.count({ where: { userId: user.id, revokedAt: null } })).toBe(0);
    expect(await db.auditLog.count({ where: { action: "ACCOUNT_DELETED", targetId: user.id } })).toBe(1);
  });

  test("AI settings tab saves consent, tools, daily limit and clears history", async ({ page }) => {
    const user = await createUser({ prefix: "setai", displayName: "AI Settings Owner" });
    const conv = await db.aIConversation.create({
      data: {
        userId: user.id,
        title: "Seed AI chat",
        messages: {
          create: [
            { role: "user", content: "seed question" },
            { role: "assistant", content: "seed answer" },
          ],
        },
      },
    });
    await db.aIUsage.create({
      data: { userId: user.id, provider: "openai", model: "gpt-4o-mini", tokensIn: 10, tokensOut: 5 },
    });
    await openWorkspace(page, user.id);
    await openSettings(page);
    await page.getByRole("tab", { name: "AI", exact: true }).click();

    const consent = page.getByRole("switch", { name: "Allow sending AI data to providers" });
    await expect(consent).toHaveAttribute("aria-checked", "false");
    await consent.click();
    const tools = page.getByRole("switch", { name: "AI tools" });
    await expect(tools).toHaveAttribute("aria-checked", "true");
    await tools.click();
    await page.getByLabel("Daily limit").fill("50000");
    await page.getByRole("button", { name: "Save", exact: true }).click();

    await expect
      .poll(async () => {
        const s = await db.userAISettings.findUnique({ where: { userId: user.id } });
        return s && {
          providerConsent: s.providerConsent,
          allowTools: s.allowTools,
          dailyTokenLimit: s.dailyTokenLimit,
        };
      })
      .toEqual({ providerConsent: true, allowTools: false, dailyTokenLimit: 50000 });

    await page.getByRole("button", { name: "Clear AI history" }).click();
    await expect
      .poll(async () => (await db.aIConversation.findUniqueOrThrow({ where: { id: conv.id } })).deletedAt, {
        timeout: 5000,
      })
      .not.toBeNull();
    expect(await db.aIMessage.count({ where: { conversationId: conv.id } })).toBe(0);
    expect(await db.aIUsage.count({ where: { userId: user.id } })).toBe(0);
    expect(await db.auditLog.count({ where: { userId: user.id, action: "AI_HISTORY_CLEARED" } })).toBe(1);
  });
});
