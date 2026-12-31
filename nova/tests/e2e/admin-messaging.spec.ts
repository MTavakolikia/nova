import {
  test,
  expect,
  SUPER_ADMIN_EMAIL,
  db,
  createUser,
  openWorkspace,
  sessionFor,
  apiAs,
} from "./helpers";

test.describe("admin direct messaging", () => {
  test("super admin sends reviewed direct messages with audit trail and silent option", async ({ page }) => {
    test.setTimeout(120_000);
    const admin = await db.user.findUniqueOrThrow({ where: { email: SUPER_ADMIN_EMAIL } });
    const target = await createUser({ prefix: "admmsg", displayName: "Message Target" });
    const targetSession = await sessionFor(target.id);

    await openWorkspace(page, admin.id);
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("button", { name: "Admin", exact: true })
      .click();
    await page.getByRole("tab", { name: "Users" }).click();
    await page.getByLabel("Search users").fill(target.username);

    const row = page.locator("tbody tr", { hasText: target.username });
    await expect(row).toBeVisible();
    await expect(row).toContainText(target.displayName);
    await row.getByRole("button", { name: "Send message" }).click();

    const dialog = page.getByRole("dialog", { name: `Send message to ${target.displayName}` });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(`@${target.username}`);
    await expect(dialog).toContainText(target.email);
    await expect(dialog.getByRole("button", { name: "Review message" })).toBeDisabled();

    await dialog.getByLabel("Message").fill("Hello from Nova support");
    await expect(dialog.getByRole("button", { name: "Review message" })).toBeEnabled();
    await dialog.getByRole("button", { name: "Review message" }).click();
    await expect(dialog.getByText("Review before sending")).toBeVisible();
    await expect(dialog).toContainText("Hello from Nova support");
    await expect(dialog.getByRole("button", { name: "Send message" })).toBeVisible();
    await dialog.getByRole("button", { name: "Send message" }).click();

    await expect(dialog.getByRole("heading", { name: "Message sent" })).toBeVisible();
    await expect(dialog).toContainText("Your message to Message Target is saved in your conversation history.");

    // Persisted as a real private conversation with the admin as sender.
    const message = await db.message.findFirstOrThrow({
      where: { content: "Hello from Nova support", senderId: admin.id },
      include: { conversation: { include: { members: true } } },
    });
    expect(message.silent).toBe(false);
    expect(message.conversation.type).toBe("PRIVATE");
    expect(message.conversation.members.map((m) => m.userId).sort()).toEqual([admin.id, target.id].sort());

    // Notification created for the recipient and audit recorded.
    const notification = await db.notification.findFirst({
      where: { userId: target.id, dataJson: { path: ["messageId"], equals: message.id } },
    });
    expect(notification).toBeTruthy();
    const audit = await db.auditLog.findFirst({
      where: { userId: admin.id, action: "ADMIN_MESSAGE_SENT", targetId: target.id },
      orderBy: { createdAt: "desc" },
    });
    expect(audit).toBeTruthy();

    // Recipient conversation history contains it with the correct sender identity.
    const history = await apiAs<{ messages: Array<{ id: string; sender?: { id: string } | null }> }>(
      targetSession.token,
      "GET",
      `/api/conversations/${message.conversationId}/messages?limit=20`
    );
    const received = history.messages.find((m) => m.id === message.id);
    expect(received?.sender?.id).toBe(admin.id);

    // Silent follow-up: persisted without creating a notification.
    const notifBefore = await db.notification.count({ where: { userId: target.id } });
    await dialog.getByRole("button", { name: "Send another" }).click();
    await dialog.getByLabel("Message").fill("Quiet follow-up");
    await dialog.getByLabel("Send silently").check();
    await dialog.getByRole("button", { name: "Review message" }).click();
    await expect(dialog).toContainText("It will be delivered silently.");
    await dialog.getByRole("button", { name: "Send message" }).click();
    await expect(dialog.getByRole("heading", { name: "Message sent" })).toBeVisible();

    const silentMessage = await db.message.findFirstOrThrow({
      where: { content: "Quiet follow-up", senderId: admin.id },
    });
    expect(silentMessage.silent).toBe(true);
    expect(await db.notification.count({ where: { userId: target.id } })).toBe(notifBefore);

    // Cleanup UI-level close works and the success feedback is shown.
    await dialog.getByRole("button", { name: "Close" }).last().click();
    await expect(dialog).toHaveCount(0);
  });

  test("normal users cannot send admin direct messages", async ({ page }) => {
    const user = await createUser({ prefix: "admdeny", displayName: "Denied Sender" });
    const target = await createUser({ prefix: "admdenyt", displayName: "Denied Target" });
    const { token } = await sessionFor(user.id);
    const res = await page.request.post(`/api/admin/users/${target.id}/messages`, {
      headers: { cookie: `nova_session=${token}`, "x-forwarded-for": "10.44.44.44" },
      data: { content: "should not send" },
    });
    expect(res.status()).toBe(403);
    expect(await db.message.count({ where: { senderId: user.id, content: "should not send" } })).toBe(0);
  });
});
