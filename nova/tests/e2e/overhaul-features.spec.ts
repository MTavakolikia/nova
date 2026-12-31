import {
  test,
  expect,
  createUser,
  createPrivateConversation,
  openWorkspace,
  loginAs,
  sessionFor,
  apiAs,
  db,
  waitFor,
} from "./helpers";

test.describe("contacts experience", () => {
  test("adds a contact with local names, edits the name, confirms removal and unblocks", async ({ page }) => {
    const me = await createUser({ prefix: "ctowner", displayName: "Contacts Owner" });
    const peer = await createUser({ prefix: "ctpeer", displayName: "Peer Person" });
    const blockedPeer = await createUser({ prefix: "ctblock", displayName: "Blocked Person" });
    const { token } = await sessionFor(me.id);
    await apiAs(token, "POST", "/api/contacts", { action: "block", userId: blockedPeer.id, reason: "test" });

    await openWorkspace(page, me.id);
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("button", { name: "Contacts", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "Contacts" });
    await expect(dialog).toBeVisible();

    // Empty state is actionable before any contact exists.
    await expect(dialog.getByText("No contacts yet")).toBeVisible();
    await dialog.getByRole("button", { name: "Add your first contact" }).click();
    const addDialog = page.getByRole("dialog", { name: "Add contact" });
    await expect(addDialog).toBeVisible();

    // Client-side validation
    await addDialog.getByRole("button", { name: "Add contact" }).click();
    await expect(addDialog.getByText("First name is required")).toBeVisible();
    await expect(addDialog.getByText("Username is required")).toBeVisible();
    await addDialog.getByLabel("First name").fill("Grace");
    await addDialog.getByLabel("Last name").fill("Hopper");
    await addDialog.getByLabel("Username").fill("not valid!");
    await addDialog.getByRole("button", { name: "Add contact" }).click();
    await expect(addDialog.getByText(/Enter a valid username/)).toBeVisible();

    // Unknown username gives a lookup error from the server
    await addDialog.getByLabel("Username").fill("no_such_user_anywhere");
    await addDialog.getByRole("button", { name: "Add contact" }).click();
    await expect(addDialog.getByText("No Nova user was found with that username.")).toBeVisible();

    // Valid username adds the contact with local first/last names
    await addDialog.getByLabel("Username").fill(`@${peer.username}`);
    await addDialog.getByRole("button", { name: "Add contact" }).click();
    await expect(addDialog).toHaveCount(0);
    await expect(dialog.getByRole("status")).toContainText("Grace was added to your contacts.");

    const row = dialog.getByTestId("contact-row").filter({ hasText: "Grace Hopper" });
    await expect(row).toBeVisible();
    await expect(row).toContainText(`@${peer.username}`);
    const saved = await db.contact.findUniqueOrThrow({
      where: { ownerId_contactId: { ownerId: me.id, contactId: peer.id } },
    });
    expect(saved.firstName).toBe("Grace");
    expect(saved.lastName).toBe("Hopper");
    expect(saved.alias).toBe("Grace Hopper");

    // Duplicate add is rejected in the dialog
    await dialog.getByRole("button", { name: "Add Contact" }).click();
    const addAgain = page.getByRole("dialog", { name: "Add contact" });
    await addAgain.getByLabel("First name").fill("Grace");
    await addAgain.getByLabel("Username").fill(peer.username);
    await addAgain.getByRole("button", { name: "Add contact" }).click();
    await expect(addAgain.getByText("This person is already in your contacts.")).toBeVisible();
    await addAgain.getByRole("button", { name: "Cancel" }).click();
    await expect(addAgain).toHaveCount(0);

    // Profile viewer + edit local name
    await row.getByRole("button", { name: `Open profile ${peer.displayName}` }).click();
    const profile = page.getByRole("dialog", { name: "Profile: Grace Hopper" });
    await expect(profile).toBeVisible();
    await expect(profile).toContainText(`@${peer.username}`);
    await profile.getByRole("button", { name: "Edit name" }).click();
    const edit = page.getByRole("dialog", { name: "Edit contact" });
    await expect(edit).toBeVisible();
    await expect(edit.getByLabel("First name")).toHaveValue("Grace");
    await expect(edit.getByLabel("Last name")).toHaveValue("Hopper");
    await edit.getByLabel("Last name").fill("Murray");
    await edit.getByRole("button", { name: "Save changes" }).click();
    await expect(edit).toHaveCount(0);
    const updatedRow = dialog.getByTestId("contact-row").filter({ hasText: "Grace Murray" });
    await expect(updatedRow).toBeVisible();
    await expect
      .poll(async () => (await db.contact.findUniqueOrThrow({ where: { ownerId_contactId: { ownerId: me.id, contactId: peer.id } } })).lastName)
      .toBe("Murray");

    // Context menu -> Remove -> confirmation dialog (Cancel keeps row, confirm removes)
    await updatedRow.getByRole("button", { name: `More actions for ${peer.displayName}` }).click();
    const menu = page.getByRole("menu", { name: "Actions for Grace Murray" });
    await expect(menu).toBeVisible();
    await menu.getByRole("menuitem", { name: "Remove" }).click();
    const confirm = page.getByRole("dialog", { name: "Remove contact" });
    await expect(confirm).toBeVisible();
    await expect(confirm).toContainText("Grace Murray");
    await confirm.getByRole("button", { name: "Cancel" }).click();
    await expect(confirm).toHaveCount(0);
    await expect(updatedRow).toBeVisible();

    await updatedRow.getByRole("button", { name: `More actions for ${peer.displayName}` }).click();
    await page.getByRole("menu", { name: "Actions for Grace Murray" }).getByRole("menuitem", { name: "Remove" }).click();
    await page.getByRole("dialog", { name: "Remove contact" }).getByRole("button", { name: "Remove", exact: true }).click();
    await expect(dialog.getByTestId("contact-row").filter({ hasText: "Grace Murray" })).toHaveCount(0);
    await expect.poll(async () => db.contact.count({ where: { ownerId: me.id, contactId: peer.id } })).toBe(0);

    // Blocked users section unblocks
    const blockedRow = dialog.getByTestId("blocked-row").filter({ hasText: blockedPeer.displayName });
    await expect(blockedRow).toBeVisible();
    await blockedRow.getByRole("button", { name: "Unblock" }).click();
    await expect(dialog.getByTestId("blocked-row").filter({ hasText: blockedPeer.displayName })).toHaveCount(0);
    await expect.poll(async () => db.blockedUser.count({ where: { blockerId: me.id, blockedId: blockedPeer.id } })).toBe(0);
  });
});

test.describe("scheduled messages", () => {
  test("scheduling modal validates, schedules, edits, reschedules, deletes and sends now", async ({ page }) => {
    test.setTimeout(120_000);
    const me = await createUser({ prefix: "schme", displayName: "Scheduler" });
    const peer = await createUser({ prefix: "schpeer", displayName: "Schedule Peer" });
    const convId = await createPrivateConversation(me.id, peer.id, "Schedule Chat");
    const { token } = await sessionFor(me.id);
    await openWorkspace(page, me.id);
    await page.getByRole("button", { name: /Schedule Peer/ }).first().click();
    await expect(page.locator("header").getByText("Schedule Chat", { exact: true })).toBeVisible();

    const composer = page.getByPlaceholder(/Write a message/);
    await composer.fill("scheduled via modal");
    await composer.hover();
    await page.getByRole("button", { name: "Schedule message" }).click();

    const modal = page.getByRole("dialog", { name: "Schedule message" });
    await expect(modal).toBeVisible();
    const preview = modal.getByRole("region", { name: "Message preview" });
    await expect(preview).toContainText("scheduled via modal");
    await expect(preview).toContainText("Scheduler");
    await expect(preview).toContainText("to Schedule Chat");
    await expect(modal.getByRole("button", { name: /Later today/ })).toBeVisible();
    await expect(modal.getByRole("button", { name: /Tomorrow morning/ })).toBeVisible();
    await expect(modal.getByRole("button", { name: /Tomorrow evening/ })).toBeVisible();

    // Past date is rejected and blocks submission.
    const dateInput = modal.getByLabel(/Date & time/);
    await dateInput.fill("2020-01-01T10:00");
    await expect(modal.getByRole("alert")).toContainText(/future/i);
    await expect(modal.getByRole("button", { name: "Schedule", exact: true })).toBeDisabled();

    // Quick preset sets a valid future time and schedules.
    await modal.getByRole("button", { name: /Tomorrow morning/ }).click();
    await expect(modal.getByRole("button", { name: "Schedule", exact: true })).toBeEnabled();
    await modal.getByRole("button", { name: "Schedule", exact: true }).click();
    await expect(modal).toHaveCount(0);

    const created = await waitFor(async () =>
      db.message.findFirst({ where: { conversationId: convId, content: "scheduled via modal" } })
    );
    expect(created.scheduledFor).not.toBeNull();
    expect(created.publishedAt).toBeNull();
    expect(created.scheduledFor!.getTime()).toBeGreaterThan(Date.now());
    const scheduledHour = created.scheduledFor!.getHours();
    expect(scheduledHour).toBe(9);

    // Manage pending messages: edit
    await composer.hover();
    await page.getByRole("button", { name: "Manage pending messages" }).click();
    const manager = page.getByRole("dialog", { name: "Scheduled messages" });
    await expect(manager).toBeVisible();
    const item = manager.locator("li").filter({ hasText: "scheduled via modal" });
    await expect(item).toBeVisible();
    await item.getByRole("button", { name: "Edit" }).click();
    const editModal = page.getByRole("dialog", { name: "Edit scheduled message" });
    await expect(editModal).toBeVisible();
    await editModal.getByLabel("Message").fill("edited scheduled");
    await editModal.getByRole("button", { name: "Save" }).click();
    await expect(editModal).toHaveCount(0);
    await expect(manager.locator("li").filter({ hasText: "edited scheduled" })).toBeVisible();
    await expect
      .poll(async () => (await db.message.findUniqueOrThrow({ where: { id: created.id } })).content)
      .toBe("edited scheduled");

    // Reschedule through the same modal
    await manager.locator("li").filter({ hasText: "edited scheduled" }).getByRole("button", { name: "Reschedule" }).click();
    const reschedule = page.getByRole("dialog", { name: "Reschedule message" });
    await expect(reschedule).toBeVisible();
    await expect(reschedule.getByRole("region", { name: "Message preview" })).toContainText("edited scheduled");
    await reschedule.getByRole("button", { name: /Tomorrow evening/ }).click();
    await reschedule.getByRole("button", { name: "Update schedule" }).click();
    await expect(reschedule).toHaveCount(0);
    await expect
      .poll(async () => (await db.message.findUniqueOrThrow({ where: { id: created.id } })).scheduledFor?.getHours())
      .toBe(18);

    // Delete requires confirmation; cancel keeps it, confirm removes it
    const editedItem = manager.locator("li").filter({ hasText: "edited scheduled" });
    await editedItem.getByRole("button", { name: "Delete" }).click();
    const confirmDelete = page.getByRole("dialog", { name: "Delete scheduled message?" });
    await expect(confirmDelete).toBeVisible();
    await confirmDelete.getByRole("button", { name: "Cancel" }).click();
    await expect(confirmDelete).toHaveCount(0);
    await expect(editedItem).toBeVisible();
    await editedItem.getByRole("button", { name: "Delete" }).click();
    await page
      .getByRole("dialog", { name: "Delete scheduled message?" })
      .getByRole("button", { name: "Delete", exact: true })
      .click();
    await expect(manager.locator("li").filter({ hasText: "edited scheduled" })).toHaveCount(0);
    await expect(manager.getByText("Nothing scheduled")).toBeVisible();
    const cancelled = await db.message.findUniqueOrThrow({ where: { id: created.id } });
    expect(cancelled.deletedAt).not.toBeNull();

    // Send now publishes a pending message into history
    const futureIso = new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString();
    const pending = await apiAs<{ message: { id: string } }>(token, "POST", `/api/conversations/${convId}/messages`, {
      type: "TEXT",
      content: "send now candidate",
      scheduledFor: futureIso,
    });
    await manager.getByRole("button", { name: "Refresh scheduled messages" }).click();
    const pendingItem = manager.locator("li").filter({ hasText: "send now candidate" });
    await expect(pendingItem).toBeVisible();
    await pendingItem.getByRole("button", { name: "Send now" }).click();
    await expect(manager.locator("li").filter({ hasText: "send now candidate" })).toHaveCount(0);
    await expect
      .poll(async () => {
        const row = await db.message.findUniqueOrThrow({ where: { id: pending.message.id } });
        return { scheduledFor: row.scheduledFor, published: row.publishedAt !== null };
      })
      .toEqual({ scheduledFor: null, published: true });

    await manager.getByRole("button", { name: "Cancel", exact: true }).or(manager.getByRole("button", { name: "Close" })).first().click();
    await expect(manager).toHaveCount(0);
    await expect(page.getByText("send now candidate").first()).toBeVisible();
  });

  test("mobile More sheet opens the scheduling modal as a bottom sheet", async ({ page }) => {
    const me = await createUser({ prefix: "schmob", displayName: "Mobile Scheduler" });
    const peer = await createUser({ prefix: "schmobp", displayName: "Mobile Peer" });
    const convId = await createPrivateConversation(me.id, peer.id, "Mobile Schedule");
    await loginAs(page, me.id);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/app?chat=${convId}`);
    const composer = page.getByPlaceholder(/Write a message/);
    await expect(composer).toBeVisible();
    await composer.fill("mobile scheduled text");
    await page.getByRole("button", { name: "More message options" }).click();
    const sheet = page.getByRole("dialog", { name: "Message options" });
    await expect(sheet).toBeVisible();
    await sheet.getByRole("button", { name: /Schedule message/ }).click();
    const modal = page.getByRole("dialog", { name: "Schedule message" });
    await expect(modal).toBeVisible();
    await expect
      .poll(async () => {
        const box = await modal.boundingBox();
        return box ? Math.round(box.width) : 0;
      })
      .toBeGreaterThanOrEqual(389);
    const box = await modal.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(-1);
    expect(box!.x + box!.width).toBeLessThanOrEqual(391);
    await expect(modal.getByRole("region", { name: "Message preview" })).toContainText("mobile scheduled text");
    await modal.getByRole("button", { name: "Cancel" }).click();
    await expect(modal).toHaveCount(0);
    await expect(composer).toHaveValue("mobile scheduled text");
  });
});
