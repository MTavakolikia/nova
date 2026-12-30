import {
  test,
  expect,
  createUser,
  openWorkspace,
  createPrivateConversation,
  sendChatMessage,
  db,
} from "./helpers";

test.describe("rich text, polls and checklists", () => {
  test("renders safe rich entities and never executes message HTML", async ({ page }) => {
    const me = await createUser({ prefix: "richme", displayName: "Rich Owner" });
    const peer = await createUser({ prefix: "richpeer", displayName: "Rich Peer" });
    await createPrivateConversation(me.id, peer.id, "Rich Chat");
    await openWorkspace(page, me.id);
    await page.getByRole("button", { name: new RegExp(peer.displayName) }).first().click();

    await sendChatMessage(page, "Hello **bold** and [Nova](https://example.com) [bad](javascript:alert(1))");
    const strong = page.locator("strong", { hasText: "bold" });
    await expect(strong).toBeVisible();
    expect(await strong.textContent()).toBe("bold");
    const link = page.getByRole("link", { name: "Nova" });
    await expect(link).toHaveAttribute("href", "https://example.com/");
    await expect(link).toHaveAttribute("target", "_blank");
    expect(await link.getAttribute("rel")).toContain("noopener");
    expect(await page.locator('a[href^="javascript:"]').count()).toBe(0);

    await sendChatMessage(page, "<img src=x onerror=window.__richXss=1> <script>window.__richXss=2</script>");
    await expect(page.getByText("<img src=x onerror=window.__richXss=1> <script>window.__richXss=2</script>")).toBeVisible();
    expect(await page.locator("img[src='x']").count()).toBe(0);
    expect(await page.evaluate(() => (window as unknown as { __richXss?: number }).__richXss)).toBeUndefined();

    // Reload: entities are persisted in PostgreSQL and re-rendered from DB.
    await page.reload();
    await expect(page.getByRole("navigation", { name: "Main navigation" })).toBeVisible();
    await page.getByRole("button", { name: new RegExp(peer.displayName) }).first().click();
    await expect(page.locator("strong", { hasText: "bold" })).toBeVisible();
    const stored = await db.message.findFirstOrThrow({ where: { senderId: me.id, content: { contains: "Hello" } } });
    expect(Array.isArray(stored.entitiesJson)).toBe(true);
  });

  test("creates a poll, votes, closes it, and toggles a shared checklist", async ({ page }) => {
    const me = await createUser({ prefix: "pollme", displayName: "Poll Owner" });
    const peer = await createUser({ prefix: "pollpeer", displayName: "Poll Peer" });
    await createPrivateConversation(me.id, peer.id, "Poll Chat");
    await openWorkspace(page, me.id);
    await page.getByRole("button", { name: new RegExp(peer.displayName) }).first().click();

    // Poll creator dialog
    await page.getByRole("button", { name: "Create poll" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByTestId("structured-question").fill("Best editor?");
    await dialog.getByTestId("structured-option-0").fill("Nova");
    await dialog.getByTestId("structured-option-1").fill("Other");
    await dialog.getByTestId("structured-submit").click();
    await expect(dialog).toHaveCount(0);

    const pollText = page.getByText("Best editor?");
    await expect(pollText).toBeVisible();
    expect(await db.poll.count()).toBeGreaterThan(0);
    const poll = await db.poll.findFirstOrThrow({ where: { question: "Best editor?" } });
    const novaOption = await db.pollOption.findFirstOrThrow({ where: { pollId: poll.id, text: "Nova" } });

    await page.getByRole("button", { name: /Nova — 0 votes/ }).click();
    await expect(page.getByText("1 votes").first()).toBeVisible();
    await expect.poll(async () => db.pollVote.count({ where: { pollId: poll.id, optionId: novaOption.id } })).toBe(1);

    // Close poll
    await page.getByRole("button", { name: "Close poll" }).click();
    await expect.poll(async () => (await db.poll.findUniqueOrThrow({ where: { id: poll.id } })).closedAt).not.toBeNull();
    await expect(page.getByRole("button", { name: /Nova — 1 votes/ })).toBeDisabled();

    // Checklist creator dialog
    await page.getByRole("button", { name: "Create checklist" }).click();
    const checklistDialog = page.getByRole("dialog");
    await checklistDialog.getByTestId("structured-checklist-title").fill("Ship list");
    await checklistDialog.getByTestId("structured-checklist-items").fill("Write tests\nUpdate docs");
    await checklistDialog.getByTestId("structured-submit").click();
    await expect(checklistDialog).toHaveCount(0);
    await expect(page.getByText("Ship list")).toBeVisible();
    await expect(page.getByText("0/2")).toBeVisible();

    // The last checkbox on the page is the second item ("Update docs").
    const secondItem = page.getByRole("checkbox").last();
    await secondItem.click();
    await expect(page.getByText("1/2")).toBeVisible();
    await expect(secondItem).toBeChecked();
    await expect.poll(async () => {
      const row = await db.checklistItem.findFirstOrThrow({ where: { text: "Update docs" } });
      return row.done;
    }).toBe(true);
  });
});
