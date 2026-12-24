import {
  test,
  expect,
  SUPER_ADMIN_EMAIL,
  SUPER_ADMIN_USERNAME,
  SUPER_ADMIN_PASSWORD,
  db,
  unique,
  createUser,
  createPrivateConversation,
  sessionFor,
  sendMessageAs,
  apiAs,
  uiLogin,
  expectLoggedInWorkspace,
  openWorkspace,
  serverApi,
} from "./helpers";

test.describe("super admin console", () => {
  test("env-provisioned super admin logs in and sees the admin navigation", async ({ page }) => {
    await uiLogin(page, SUPER_ADMIN_EMAIL, SUPER_ADMIN_PASSWORD);
    await expectLoggedInWorkspace(page);

    const nav = page.getByRole("navigation", { name: "Main navigation" });
    await expect(nav.getByRole("button")).toHaveCount(11);

    await nav.getByRole("button", { name: "Admin", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Admin console" })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByText(/Snapshot generated/)).toBeVisible();

    await page.getByRole("tab", { name: "Users" }).click();
    await page.getByLabel("Search users").fill(SUPER_ADMIN_USERNAME);
    await expect(page.getByText(SUPER_ADMIN_EMAIL)).toBeVisible();
    await expect(page.getByRole("button", { name: "New user" })).toBeVisible();
  });

  test("normal users keep 10 nav buttons, never see Admin, and get 403 from admin APIs", async ({
    page,
  }) => {
    const user = await createUser({ prefix: "noadmin", displayName: "No Admin" });
    await openWorkspace(page, user.id);

    const nav = page.getByRole("navigation", { name: "Main navigation" });
    await expect(nav.getByRole("button")).toHaveCount(10);
    await expect(nav.getByRole("button", { name: "Admin", exact: true })).toHaveCount(0);

    const { token } = await sessionFor(user.id);
    const denied = await serverApi("GET", "/api/admin/overview", undefined, { token });
    expect(denied.status).toBe(403);
    const auditDenied = await serverApi("GET", "/api/admin/audit", undefined, { token });
    expect(auditDenied.status).toBe(403);
    const overview = await serverApi("GET", "/api/admin/overview");
    expect(overview.status).toBe(401);
  });

  test("super admin creates, searches, suspends and unsuspends a user from the console", async ({
    page,
  }) => {
    const admin = await db.user.findUniqueOrThrow({ where: { email: SUPER_ADMIN_EMAIL } });
    const username = unique("admuser");
    const email = `${username}@e2e.test`;
    const displayName = "Admin UI Managed";
    const password = "AdminUiManaged!2026";

    await openWorkspace(page, admin.id);
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("button", { name: "Admin", exact: true })
      .click();
    await page.getByRole("tab", { name: "Users" }).click();

    await page.getByRole("button", { name: "New user" }).click();
    const createDialog = page.getByRole("dialog", { name: "Create user" });
    await expect(createDialog).toBeVisible();
    await createDialog.getByLabel("Display name").fill(displayName);
    await createDialog.getByLabel("Email", { exact: true }).fill(email);
    await createDialog.getByLabel("Username").fill(username);
    await createDialog.getByLabel("Temporary password").fill(password);
    await createDialog.getByLabel("Role").selectOption("USER");
    await createDialog.getByRole("button", { name: "Create user" }).click();

    await expect(page.getByRole("status").filter({ hasText: "User created" })).toBeVisible();
    const created = await db.user.findUniqueOrThrow({ where: { email } });
    expect(created.role).toBe("USER");
    expect(created.passwordHash).not.toBeNull();
    expect(created.passwordHash).not.toContain(password);

    await page.getByLabel("Search users").fill(username);
    const row = page.locator("tbody tr", { hasText: username });
    await expect(row).toBeVisible();
    await expect(row).toContainText(displayName);

    await row.getByRole("button", { name: "Suspend" }).click();
    const suspendDialog = page.getByRole("dialog", { name: `Suspend ${displayName}` });
    await suspendDialog.getByLabel("Reason (shown in audit log)").fill("E2E suspend check");
    await suspendDialog.getByRole("button", { name: "Suspend user" }).click();
    await expect(page.getByRole("status").filter({ hasText: "User suspended" })).toBeVisible();
    const suspended = await db.user.findUniqueOrThrow({ where: { id: created.id } });
    expect(suspended.suspendedAt).not.toBeNull();
    expect(suspended.suspendedReason).toBe("E2E suspend check");

    const suspendedRow = page.locator("tbody tr", { hasText: username });
    await expect(suspendedRow).toContainText("Suspended");
    await suspendedRow.getByRole("button", { name: "Unsuspend" }).click();
    const unsuspendDialog = page.getByRole("dialog", { name: "Unsuspend user" });
    await unsuspendDialog.getByRole("button", { name: "Unsuspend" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Unsuspend completed" })).toBeVisible();
    const unsuspended = await db.user.findUniqueOrThrow({ where: { id: created.id } });
    expect(unsuspended.suspendedAt).toBeNull();
  });

  test("super admin resolves a reported message from the moderation queue", async ({ page }) => {
    const reporter = await createUser({ prefix: "repter", displayName: "Report Author" });
    const peer = await createUser({ prefix: "reppeer", displayName: "Report Peer" });
    const conversationId = await createPrivateConversation(reporter.id, peer.id, "Moderation Chat");
    const { token } = await sessionFor(reporter.id);
    const message = await sendMessageAs(token, conversationId, "reported UI message body");
    const reason = `E2E report ${unique("reason")}`;
    await apiAs(token, "POST", "/api/contacts", {
      action: "report",
      targetType: "MESSAGE",
      targetId: message.id,
      reason,
    });
    const report = await db.report.findFirstOrThrow({ where: { targetId: message.id, reason } });

    const admin = await db.user.findUniqueOrThrow({ where: { email: SUPER_ADMIN_EMAIL } });
    await openWorkspace(page, admin.id);
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("button", { name: "Admin", exact: true })
      .click();
    await page.getByRole("tab", { name: "Reports" }).click();

    const card = page.locator("article", { hasText: reason });
    await expect(card).toBeVisible();
    await expect(card).toContainText("reported UI message body");
    await card.getByRole("button", { name: "Resolve" }).click();

    const dialog = page.getByRole("dialog", { name: "Resolve report" });
    await dialog.getByLabel("Resolution note (optional)").fill("Removed after review");
    await dialog.getByRole("button", { name: "Resolve" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Report resolved" })).toBeVisible();

    const resolved = await db.report.findUniqueOrThrow({ where: { id: report.id } });
    expect(resolved.status).toBe("RESOLVED");
    expect(resolved.resolvedById).toBe(admin.id);
    expect(resolved.resolutionNote).toBe("Removed after review");

    await page.getByRole("tab", { name: "Audit" }).click();
    await page.getByLabel("Filter by action").fill("ADMIN_REPORT_UPDATED");
    await expect(page.getByText("ADMIN_REPORT_UPDATED").first()).toBeVisible();
  });

  test("super admin moderates conversations and messages and loads AI statistics", async ({ page }) => {
    const owner = await createUser({ prefix: "modown", displayName: "Mod Owner" });
    const peer = await createUser({ prefix: "modpeer", displayName: "Mod Peer" });
    const title = unique("Moderated Chat");
    const conversationId = await createPrivateConversation(owner.id, peer.id, title);
    const { token } = await sessionFor(owner.id);
    const content = unique("moderated message body");
    await sendMessageAs(token, conversationId, content);

    const admin = await db.user.findUniqueOrThrow({ where: { email: SUPER_ADMIN_EMAIL } });
    await openWorkspace(page, admin.id);
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("button", { name: "Admin", exact: true })
      .click();

    // Conversation metadata edit, soft delete and restore.
    await page.getByRole("tab", { name: "Conversations" }).click();
    await page.getByLabel("Search conversations").fill(conversationId);
    const conversationRow = page.locator("tbody tr", { hasText: conversationId });
    await expect(conversationRow).toBeVisible();
    await conversationRow.getByRole("button", { name: "Edit" }).click();
    const editDialog = page.getByRole("dialog", { name: "Edit conversation" });
    await editDialog.getByLabel("Title").fill(`${title} edited`);
    await editDialog.getByLabel("Description").fill("Moderated description");
    await editDialog.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Conversation updated" })).toBeVisible();
    await expect
      .poll(async () => {
        const row = await db.conversation.findUniqueOrThrow({ where: { id: conversationId } });
        return { title: row.title, description: row.description };
      })
      .toEqual({ title: `${title} edited`, description: "Moderated description" });

    const editedRow = page.locator("tbody tr", { hasText: conversationId });
    await editedRow.getByRole("button", { name: "Delete" }).click();
    const deleteConversationDialog = page.getByRole("dialog", { name: "Delete conversation" });
    await deleteConversationDialog.getByRole("button", { name: "Delete", exact: true }).click();
    await expect
      .poll(async () => (await db.conversation.findUniqueOrThrow({ where: { id: conversationId } })).deletedAt)
      .not.toBeNull();

    const deletedRow = page.locator("tbody tr", { hasText: conversationId });
    await expect(deletedRow).toContainText("Deleted");
    await deletedRow.getByRole("button", { name: "Restore" }).click();
    const restoreConversationDialog = page.getByRole("dialog", { name: "Restore conversation" });
    await restoreConversationDialog.getByRole("button", { name: "Restore", exact: true }).click();
    await expect
      .poll(async () => (await db.conversation.findUniqueOrThrow({ where: { id: conversationId } })).deletedAt)
      .toBeNull();

    // Message moderation.
    await page.getByRole("tab", { name: "Messages" }).click();
    await page.getByLabel("Search messages", { exact: true }).fill(content);
    const messageRow = page.locator("tbody tr", { hasText: content });
    await expect(messageRow).toBeVisible();
    await messageRow.getByRole("button", { name: "Delete" }).click();
    const deleteMessageDialog = page.getByRole("dialog", { name: "Delete message" });
    await deleteMessageDialog.getByRole("button", { name: "Delete message", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "Message deleted" })).toBeVisible();
    await expect
      .poll(async () => {
        const row = await db.message.findFirstOrThrow({ where: { content } });
        return { deleted: row.deletedAt !== null, deletedForAll: row.deletedForAll };
      })
      .toEqual({ deleted: true, deletedForAll: true });

    const moderatedRow = page.locator("tbody tr", { hasText: content });
    await expect(moderatedRow).toContainText("Deleted");
    await moderatedRow.getByRole("button", { name: "Restore" }).click();
    const restoreMessageDialog = page.getByRole("dialog", { name: "Restore message" });
    await restoreMessageDialog.getByRole("button", { name: "Restore message", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "Message restored" })).toBeVisible();
    await expect
      .poll(async () => {
        const row = await db.message.findFirstOrThrow({ where: { content } });
        return { deleted: row.deletedAt !== null, deletedForAll: row.deletedForAll };
      })
      .toEqual({ deleted: false, deletedForAll: false });

    // AI & system tab renders.
    await page.getByRole("tab", { name: "AI & System" }).click();
    await expect(page.getByRole("heading", { name: "AI & system usage" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "By provider" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Tool executions" })).toBeVisible();
  });
});
