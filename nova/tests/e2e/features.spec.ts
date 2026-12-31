import {
  test,
  expect,
  createUser,
  openWorkspace,
  createPrivateConversation,
  sendMessageAs,
  sessionFor,
  apiAs,
  db,
  unique,
  TINY_PNG,
} from "./helpers";

function openChat(page: import("@playwright/test").Page, name: string) {
  return page.getByRole("button", { name: new RegExp(name) }).first().click();
}

test.describe("landing, folders, bulk actions, media lightbox and contextual AI", () => {
  test("public landing page is truthful, embeds login and supports Persian RTL toggle", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Messaging that keeps pace");
    await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Welcome back" })).toHaveCount(1);

    // Product preview is labelled and real capability sections are present.
    const preview = page.getByRole("region", { name: "Product preview" });
    await expect(preview).toBeVisible();
    await expect(page.getByRole("heading", { name: "Everything a modern messenger needs" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "An AI workspace that asks first" })).toBeVisible();
    await expect(page.getByText("It is not end-to-end encrypted", { exact: false })).toBeVisible();
    await expect(page.getByRole("link", { name: /Sign in/ }).first()).toHaveAttribute("href", "#login");

    // Locale toggle updates direction and embedded login copy.
    await page.getByRole("button", { name: "تغییر زبان به فارسی" }).click();
    await expect.poll(() => page.evaluate(() => document.documentElement.dir)).toBe("rtl");
    await expect(page.getByRole("heading", { name: "خوش آمدید" })).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toContainText("پیام‌رسانی");
  });

  test("creates a folder, moves a chat into it and deletes the folder", async ({ page }) => {
    const me = await createUser({ prefix: "folderme", displayName: "Folder Owner" });
    const peer = await createUser({ prefix: "folderpeer", displayName: "Folder Peer" });
    const convId = await createPrivateConversation(me.id, peer.id, "Folder Chat");
    const folderName = unique("Work");
    await openWorkspace(page, me.id);

    // Create a folder via the accessible dialog.
    await page.getByRole("button", { name: "New folder" }).click();
    const dialog = page.getByRole("dialog", { name: "New folder" });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel("Folder name").fill(folderName);
    await dialog.getByRole("button", { name: "Create folder" }).click();
    await expect(dialog).toHaveCount(0);
    const chip = page.getByRole("button", { name: new RegExp(folderName) });
    await expect(chip).toBeVisible();
    const folder = await db.chatFolder.findFirstOrThrow({ where: { userId: me.id, name: folderName } });

    // Move the chat into the folder from its context menu.
    const row = page.locator("div.group").filter({ hasText: peer.displayName }).first();
    await row.getByRole("button", { name: "Chat actions" }).click();
    const menu = page.getByRole("menu", { name: "Chat actions" });
    await expect(menu).toBeVisible();
    await menu.getByRole("menuitem", { name: new RegExp(folderName) }).click();
    await expect
      .poll(
        async () =>
          (
            await db.conversationMember.findFirst({
              where: { conversationId: convId, userId: me.id },
              select: { folderId: true },
            })
          )?.folderId ?? null
      )
      .toBe(folder.id);

    // The folder filter still shows the chat.
    await chip.click();
    await expect(page.getByRole("button", { name: new RegExp(peer.displayName) }).first()).toBeVisible();

    // Deleting the folder clears member assignments.
    await page.getByRole("button", { name: "New folder" }).click();
    const dialog2 = page.getByRole("dialog", { name: "New folder" });
    await dialog2.getByRole("button", { name: `Delete folder ${folderName}` }).click();
    await expect.poll(async () => db.chatFolder.count({ where: { id: folder.id } })).toBe(0);
    await expect
      .poll(
        async () =>
          (
            await db.conversationMember.findFirst({
              where: { conversationId: convId, userId: me.id },
              select: { folderId: true },
            })
          )?.folderId ?? null
      )
      .toBeNull();
    await dialog2.getByRole("button", { name: "Cancel" }).click();
  });

  test("multi-select bulk delete removes chosen messages", async ({ page }) => {
    const me = await createUser({ prefix: "bulkme", displayName: "Bulk Owner" });
    const peer = await createUser({ prefix: "bulkpeer", displayName: "Bulk Peer" });
    const convId = await createPrivateConversation(me.id, peer.id, "Bulk Chat");
    // Messages are authored by the workspace user so they are allowed to delete them.
    const meToken = (await sessionFor(me.id, "Bulk API")).token;
    await sendMessageAs(meToken, convId, "bulk message one");
    await sendMessageAs(meToken, convId, "bulk message two");

    await openWorkspace(page, me.id);
    await openChat(page, peer.displayName);
    const main = page.locator("#main-content");
    await expect(main.getByText("bulk message one")).toBeVisible();
    await expect(main.getByText("bulk message two")).toBeVisible();

    const chooseConversationAction = async (label: string) => {
      await page.getByRole("button", { name: "Conversation menu", exact: true }).click();
      await page.getByRole("menuitem", { name: label, exact: true }).click();
    };
    await chooseConversationAction("Select messages");
    const boxes = page.getByRole("checkbox");
    await expect(boxes).toHaveCount(2);
    await boxes.nth(0).check();
    await boxes.nth(1).check();
    const region = page.getByRole("region", { name: "Select messages" });
    await expect(region).toContainText("2 selected");
    await region.getByRole("button", { name: "Delete", exact: true }).click();

    await expect
      .poll(async () => db.message.count({ where: { conversationId: convId, deletedAt: { not: null } } }), {
        timeout: 5000,
      })
      .toBe(2);
    await expect(region).toHaveCount(0);
    await chooseConversationAction("Select messages");
    const remaining = page.getByRole("checkbox");
    // Deleted tombstones are not selectable; only the real messages remain in view as deleted placeholders.
    await expect(remaining).toHaveCount(0);
    await chooseConversationAction("Cancel selection");
  });

  test("image lightbox opens with zoom and download controls", async ({ page }) => {
    const me = await createUser({ prefix: "lightme", displayName: "Light Owner" });
    const peer = await createUser({ prefix: "lightpeer", displayName: "Light Peer" });
    const convId = await createPrivateConversation(me.id, peer.id, "Lightbox Chat");
    await openWorkspace(page, me.id);
    await openChat(page, peer.displayName);
    await expect(page.getByPlaceholder("Write a message…")).toBeVisible();

    await page.locator('input[type="file"]').first().setInputFiles({
      name: "photo.png",
      mimeType: "image/png",
      buffer: TINY_PNG,
    });
    await expect(page.getByRole("button", { name: "Image preview: photo.png" })).toBeVisible({ timeout: 10_000 });
    await page.getByRole("button", { name: "Image preview: photo.png" }).click();

    const dialog = page.getByRole("dialog", { name: "Image preview" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText("100%")).toBeVisible();
    await dialog.getByRole("button", { name: "Zoom in" }).click();
    await expect(dialog.getByText("125%")).toBeVisible();
    await expect(dialog.getByRole("link", { name: "Download" })).toHaveAttribute("href", /^\/api\/files\//);
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toHaveCount(0);

    expect(await db.message.count({ where: { conversationId: convId, type: "IMAGE" } })).toBe(1);
  });

  test("contextual AI actions require consent, show a preview and never send implicitly", async ({ page }) => {
    const me = await createUser({ prefix: "ctxme", displayName: "Context Owner" });
    const peer = await createUser({ prefix: "ctxpeer", displayName: "Context Peer" });
    const convId = await createPrivateConversation(me.id, peer.id, "Context Chat");
    const peerToken = (await sessionFor(peer.id)).token;
    await sendMessageAs(peerToken, convId, "Could you review this draft?");

    await openWorkspace(page, me.id);
    await openChat(page, peer.displayName);
    const composer = page.getByPlaceholder("Write a message…");
    await expect(composer).toBeVisible();
    await expect(page.locator("#main-content").getByText("Could you review this draft?")).toBeVisible();
    await composer.fill("Draft text to rewrite");

    // Without consent the action explains exactly what is missing.
    await page.getByRole("button", { name: "AI actions", exact: true }).click();
    let dialog = page.getByRole("dialog", { name: "AI actions" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Rewrite", exact: true }).click();
    await expect(dialog.getByRole("alert")).toContainText(
      "Enable AI data-processing consent in Settings before using AI features"
    );
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);

    // Enable consent and run the action; the result is only a preview.
    const meToken = (await sessionFor(me.id, "Context AI")).token;
    await apiAs(meToken, "PATCH", "/api/ai/usage", {
      providerConsent: true,
      allowTools: false,
      dailyTokenLimit: 100000,
    });
    await page.getByRole("button", { name: "AI actions", exact: true }).click();
    dialog = page.getByRole("dialog", { name: "AI actions" });
    await dialog.getByRole("button", { name: "Rewrite", exact: true }).click();
    await expect(dialog.getByText("Hello from the Nova mock upstream.")).toBeVisible({ timeout: 10_000 });
    await dialog.getByRole("button", { name: "Replace draft" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(composer).toHaveValue("Hello from the Nova mock upstream.");

    // Nothing was sent without an explicit Send action.
    expect(await db.message.count({ where: { conversationId: convId } })).toBe(1);
  });
});
