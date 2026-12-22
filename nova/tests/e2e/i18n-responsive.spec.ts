import {
  test,
  expect,
  BASE_URL,
  createUser,
  createPrivateConversation,
  sessionFor,
  sendMessageAs,
  loginAs,
  openWorkspace,
  db,
} from "./helpers";

test.describe("i18n, themes and responsive layout", () => {
  test("Persian locale and theme cookies apply RTL and dark mode on auth pages", async ({ page }) => {
    const origin = new URL(BASE_URL).origin;
    await page.context().addCookies([
      { name: "nova_locale", value: "fa", url: origin },
      { name: "nova_theme", value: "dark", url: origin },
    ]);
    await page.goto("/login");
    await expect
      .poll(() =>
        page.evaluate(() => ({
          dir: document.documentElement.dir,
          lang: document.documentElement.lang,
          dark: document.documentElement.classList.contains("dark"),
        }))
      )
      .toEqual({ dir: "rtl", lang: "fa", dark: true });
    const heading = page.locator("h1");
    await expect(heading).toBeVisible();
    expect((await heading.textContent())?.trim().length).toBeGreaterThan(0);

    // Switching cookies back to English/light updates the document direction.
    await page.context().addCookies([
      { name: "nova_locale", value: "en", url: origin },
      { name: "nova_theme", value: "light", url: origin },
    ]);
    await page.reload();
    await expect
      .poll(() =>
        page.evaluate(() => ({
          dir: document.documentElement.dir,
          lang: document.documentElement.lang,
          dark: document.documentElement.classList.contains("dark"),
        }))
      )
      .toEqual({ dir: "ltr", lang: "en", dark: false });
  });

  test("stored Persian preference renders the workspace right-to-left", async ({ page }) => {
    const user = await createUser({ prefix: "setrtl", displayName: "RTL Owner" });
    await db.user.update({
      where: { id: user.id },
      data: { prefsJson: JSON.stringify({ locale: "fa", theme: "light" }) },
    });
    await openWorkspace(page, user.id);
    await expect
      .poll(() =>
        page.evaluate(() => ({
          dir: document.documentElement.dir,
          lang: document.documentElement.lang,
        }))
      )
      .toEqual({ dir: "rtl", lang: "fa" });
    // The navigation remains usable in RTL.
    const navButtons = page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("button");
    await expect(navButtons).toHaveCount(10);
  });

  test("mobile viewport navigates list, chat, back and the contacts menu", async ({ page }) => {
    const user = await createUser({ prefix: "mobme", displayName: "Mobile Owner" });
    const peer = await createUser({ prefix: "mobpeer", displayName: "Mobile Peer" });
    const convId = await createPrivateConversation(user.id, peer.id, "Mobile Chat");
    const peerToken = (await sessionFor(peer.id, "Mobile Peer API")).token;
    await sendMessageAs(peerToken, convId, "mobile hello");

    await page.setViewportSize({ width: 390, height: 844 });
    await loginAs(page, user.id);
    await page.goto("/app");

    // Desktop sidebar is hidden; the chat list is the primary screen.
    const search = page.getByLabel("Search messages and people");
    await expect(search).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Main navigation" })).toBeHidden();

    // Mobile menu opens contacts.
    await page.getByRole("button", { name: "Menu" }).click();
    const contactsDialog = page.getByRole("dialog", { name: "Contacts" });
    await expect(contactsDialog).toBeVisible();
    await contactsDialog.getByRole("button", { name: "Cancel" }).click();
    await expect(contactsDialog).toHaveCount(0);

    // Open the chat: list hides, conversation fills the viewport.
    await page.getByRole("button", { name: new RegExp(peer.displayName) }).first().click();
    await expect(page.locator("header h2")).toHaveText("Mobile Chat");
    await expect(page.getByRole("main").getByText("mobile hello")).toBeVisible();
    await expect(page.getByPlaceholder("Write a message…")).toBeVisible();
    await expect(search).toBeHidden();
    await expect(page.getByRole("button", { name: "Back" })).toBeVisible();

    // AI assistant opens as a full-width panel on mobile.
    await page.locator("header").getByTitle("AI Assistant").click();
    const aiPanel = page.locator('aside[aria-label="AI assistant"]');
    await expect(aiPanel).toBeVisible();
    const box = await aiPanel.boundingBox();
    expect(box?.width).toBeGreaterThanOrEqual(380);
    await aiPanel.getByRole("button", { name: "Close" }).click();
    await expect(aiPanel).toHaveCount(0);

    // Back returns to the list.
    await page.getByRole("button", { name: "Back" }).click();
    await expect(search).toBeVisible();
    await expect(page.getByPlaceholder("Write a message…")).toBeHidden();
  });
});
