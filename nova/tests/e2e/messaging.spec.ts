import type { Page } from "@playwright/test";
import {
  test,
  expect,
  createUser,
  openWorkspace,
  createPrivateConversation,
  createGroupConversation,
  sendMessageAs,
  apiAs,
  sessionFor,
  db,
  waitFor,
  unique,
  sendChatMessage,
  runJobsTick,
  TINY_PNG,
} from "./helpers";

function bubble(page: Page, text: string) {
  return page.locator("div.group").filter({ hasText: text }).last();
}

function composer(page: Page) {
  return page.getByPlaceholder("Write a message…");
}

function listChatButton(page: Page, title: string) {
  return page.getByRole("button", { name: new RegExp(title) }).first();
}

function conversationMenu(page: Page) {
  return page.locator("div.absolute.end-0.top-11.z-20");
}

async function openMenu(page: Page) {
  await page.locator("header").getByRole("button", { name: "Conversation menu" }).click();
  const menu = conversationMenu(page);
  await expect(menu).toBeVisible();
  return menu;
}

test.describe("messaging", () => {
  test("creates a private chat from people search and sends, edits, replies, reacts, pins and deletes messages", async ({ page }) => {
    const me = await createUser({ prefix: "msgme", displayName: "Message Owner" });
    const peer = await createUser({ prefix: "msgpeer", displayName: "Message Peer" });
    await openWorkspace(page, me.id);

    // Start a private chat from global people search.
    const search = page.getByLabel("Search messages and people");
    await search.fill(peer.username);
    const person = page.locator("button").filter({ hasText: `@${peer.username}` }).last();
    await expect(person).toBeVisible();
    await expect(page.getByText("People", { exact: true })).toBeVisible();
    await person.click();
    await expect(page.locator("header h2")).toHaveText(peer.displayName);
    await expect(listChatButton(page, peer.displayName)).toBeVisible();

    // Send a plain message.
    await sendChatMessage(page, "first message");
    await expect(bubble(page, "first message")).toBeVisible();
    // Sending is optimistic: the bubble is visible before persistence, so poll the DB.
    await expect.poll(async () => db.message.count({ where: { senderId: me.id } }), { timeout: 5000 }).toBe(1);

    // Edit the message.
    const first = bubble(page, "first message");
    await first.hover();
    await first.getByRole("button", { name: "Edit", exact: true }).click();
    await expect(composer(page)).toHaveValue("first message");
    await composer(page).fill("first message edited");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(bubble(page, "first message edited")).toBeVisible();
    await expect(bubble(page, "first message edited").getByText("edited", { exact: true })).toBeVisible();
    const editedRow = await db.message.findFirstOrThrow({ where: { senderId: me.id } });
    expect(editedRow.content).toBe("first message edited");
    expect(editedRow.editedAt).not.toBeNull();
    expect(await db.messageEdit.count({ where: { messageId: editedRow.id } })).toBe(1);

    // Reply to the message.
    const editedBubble = bubble(page, "first message edited");
    await editedBubble.hover();
    await editedBubble.getByRole("button", { name: "Reply", exact: true }).click();
    await expect(page.getByText("Reply", { exact: true }).first()).toBeVisible();
    await sendChatMessage(page, "reply body");
    await expect(bubble(page, "reply body")).toBeVisible();
    await expect(bubble(page, "reply body").getByText("Message Owner")).toBeVisible();
    await expect(bubble(page, "reply body").getByText("first message edited")).toBeVisible();

    // React to the reply (toggle on, then off).
    const replyBubble = bubble(page, "reply body");
    await replyBubble.hover();
    await replyBubble.getByRole("button", { name: "React", exact: true }).click();
    await replyBubble.getByRole("button", { name: "React 👍", exact: true }).click();
    await expect(replyBubble.getByRole("button", { name: /👍/ })).toBeVisible();
    expect(await db.messageReaction.count({ where: { userId: me.id, emoji: "👍" } })).toBe(1);

    // Pin / unpin shows the pinned banner.
    const replyBubbleAgain = bubble(page, "reply body");
    await replyBubbleAgain.hover();
    await replyBubbleAgain.getByRole("button", { name: "Pin", exact: true }).click();
    const banner = page.locator("div.border-b.bg-secondary").filter({ hasText: "reply body" });
    await expect(banner).toBeVisible();
    await replyBubbleAgain.hover();
    await replyBubbleAgain.getByRole("button", { name: "Unpin", exact: true }).click();
    await expect(banner).toHaveCount(0);

    // Delete a message (tombstone is shown).
    const replyBubbleDelete = bubble(page, "reply body");
    await replyBubbleDelete.hover();
    await replyBubbleDelete.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(page.getByText("This message was deleted")).toBeVisible();
    const deleted = await db.message.findUniqueOrThrow({ where: { id: editedRow.id } });
    expect(deleted.deletedAt).toBeNull();
    const replyRow = await db.message.findFirstOrThrow({ where: { content: "reply body" } });
    expect(replyRow.deletedAt).not.toBeNull();
  });

  test("creates a group and a channel through the new conversation dialog", async ({ page }) => {
    const me = await createUser({ prefix: "newgrpme", displayName: "Group Creator" });
    const peer = await createUser({ prefix: "newgrppeer", displayName: "Group Invitee" });
    await openWorkspace(page, me.id);

    const groupTitle = unique("Team Group");
    await page.getByRole("button", { name: "New Conversation", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "New Group", exact: true }).click();
    await dialog.getByPlaceholder("New Group").fill(groupTitle);
    await dialog.getByPlaceholder("Search", { exact: true }).fill(peer.username);
    const checkbox = dialog.getByRole("checkbox").first();
    await expect(checkbox).toBeVisible();
    await checkbox.check();
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator("header h2")).toHaveText(groupTitle);
    await expect(page.getByText("2 Members")).toBeVisible();
    await expect(listChatButton(page, groupTitle)).toBeVisible();
    const group = await db.conversation.findFirstOrThrow({ where: { title: groupTitle } });
    expect(group.type).toBe("GROUP");
    expect(await db.conversationMember.count({ where: { conversationId: group.id, leftAt: null } })).toBe(2);

    // Channel creation.
    const channelTitle = unique("News Channel");
    await page.getByRole("button", { name: "New Conversation", exact: true }).click();
    const dialog2 = page.getByRole("dialog");
    await dialog2.getByRole("button", { name: "New Channel", exact: true }).click();
    await dialog2.getByPlaceholder("New Channel").fill(channelTitle);
    await dialog2.getByRole("button", { name: "Create", exact: true }).click();
    await expect(dialog2).toHaveCount(0);
    await expect(page.locator("header h2")).toHaveText(channelTitle);
    await expect(page.getByText("Broadcast mode — you can post")).toBeVisible();
    const channel = await db.conversation.findFirstOrThrow({ where: { title: channelTitle } });
    expect(channel.type).toBe("CHANNEL");
    await expect(listChatButton(page, channelTitle)).toBeVisible();
  });

  test("forwards a message to another chat and opens it from Saved Messages", async ({ page }) => {
    const me = await createUser({ prefix: "fwdme", displayName: "Forwarder" });
    const peer = await createUser({ prefix: "fwdpeer", displayName: "Forward Peer" });
    const convId = await createPrivateConversation(me.id, peer.id, "Forward Chat");
    const token = (await sessionFor(peer.id)).token;
    await sendMessageAs(token, convId, "forward this text");
    await openWorkspace(page, me.id);

    await page.getByRole("button", { name: "New Conversation", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByPlaceholder("Search", { exact: true }).fill(peer.username);
    const row = dialog.locator("div").filter({ hasText: `@${peer.username}` }).filter({ has: page.getByRole("checkbox") }).last();
    await row.click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator("header h2")).toHaveText("Forward Chat");
    const original = bubble(page, "forward this text");
    await expect(original).toBeVisible();
    await original.hover();
    await original.getByRole("button", { name: "Forward", exact: true }).click();
    const fwdDialog = page.getByRole("dialog", { name: "Forward" });
    await expect(fwdDialog).toBeVisible();
    await fwdDialog.getByRole("button", { name: /Saved Messages/ }).click();
    await expect(fwdDialog).toHaveCount(0);
    await expect(page.getByRole("status")).toContainText("Forwarded");

    // The forwarded copy exists in Saved Messages.
    await expect
      .poll(async () => db.message.count({ where: { conversationId: me.savedConversationId, content: "forward this text" } }), {
        timeout: 5000,
      })
      .toBe(1);
    await page.getByRole("button", { name: /Saved Messages/ }).last().click();
    await expect(bubble(page, "forward this text")).toBeVisible();
  });

  test("attaches an image and a document and renders them safely", async ({ page }) => {
    const me = await createUser({ prefix: "attme", displayName: "Attach Owner" });
    const peer = await createUser({ prefix: "attpeer", displayName: "Attach Peer" });
    const convId = await createPrivateConversation(me.id, peer.id, "Attachments Chat");
    await openWorkspace(page, me.id);
    await listChatButton(page, peer.displayName).click();
    await expect(composer(page)).toBeVisible();

    const upload = page.locator('input[type="file"]').first();
    await upload.setInputFiles({ name: "photo.png", mimeType: "image/png", buffer: TINY_PNG });
    await expect(page.locator('img[alt="photo.png"]')).toBeVisible({ timeout: 10_000 });
    const imageMsg = await db.message.findFirstOrThrow({ where: { conversationId: convId, type: "IMAGE" } });
    expect(imageMsg.content).toBe("");
    const imageFile = await db.messageAttachment.findFirstOrThrow({ where: { messageId: imageMsg.id }, include: { file: true } });
    expect(imageFile.file.mimeType).toBe("image/png");
    expect(imageFile.kind).toBe("IMAGE");

    await page.locator('input[type="file"]').first().setInputFiles({
      name: "notes.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("attachment body"),
    });
    const docLink = page.getByRole("link", { name: /notes\.txt/ });
    await expect(docLink).toBeVisible({ timeout: 10_000 });
    expect(await docLink.getAttribute("href")).toMatch(/^\/api\/files\//);
    expect(await db.message.count({ where: { conversationId: convId, type: "DOCUMENT" } })).toBe(1);

    // Plain text messages are never rendered as HTML.
    await sendChatMessage(page, "<b>not bold</b> <script>window.__xss=1</script>");
    await expect(page.getByText("<b>not bold</b> <script>window.__xss=1</script>")).toBeVisible();
    expect(await page.locator("b", { hasText: "not bold" }).count()).toBe(0);
    expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
  });

  test("saves and restores drafts per conversation and schedules messages via the job tick", async ({ page }) => {
    const me = await createUser({ prefix: "draftme", displayName: "Draft Owner" });
    const peer = await createUser({ prefix: "draftpeer", displayName: "Draft Peer" });
    const convId = await createPrivateConversation(me.id, peer.id, "Draft Chat");
    await openWorkspace(page, me.id);
    await listChatButton(page, peer.displayName).click();
    await composer(page).fill("unsaved draft words");
    await expect
      .poll(async () => (await db.messageDraft.findUnique({ where: { userId_conversationId: { userId: me.id, conversationId: convId } } }))?.content ?? "", {
        timeout: 5000,
      })
      .toContain("unsaved draft words");

    await page.reload();
    await expect(page.getByRole("navigation", { name: "Main navigation" })).toBeVisible();
    await listChatButton(page, peer.displayName).click();
    await expect(composer(page)).toHaveValue("unsaved draft words");
    await composer(page).fill("");

    // Schedule a message a couple of seconds in the future, then run the job tick once it is due.
    const when = new Date(Date.now() + 2500);
    const pad = (n: number) => String(n).padStart(2, "0");
    const local = `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}T${pad(when.getHours())}:${pad(when.getMinutes())}:${pad(when.getSeconds())}`;
    await page.getByLabel("Scheduled").fill(local);
    await sendChatMessage(page, "scheduled hello");
    const scheduled = await waitFor(async () => {
      const row = await db.message.findFirst({ where: { conversationId: convId, content: "scheduled hello" } });
      return row && row.scheduledFor && !row.publishedAt ? row : null;
    });
    expect(scheduled.scheduledFor).not.toBeNull();
    await expect(page.getByTitle(scheduled.scheduledFor!.toISOString())).toBeVisible();

    // Before it is due, the job does not publish it.
    const early = await runJobsTick();
    expect(Number(early.results.publishedMessages)).toBeGreaterThanOrEqual(0);
    expect((await db.message.findUniqueOrThrow({ where: { id: scheduled.id } })).publishedAt).toBeNull();

    await waitFor(async () => Date.now() >= new Date(scheduled.scheduledFor!).getTime());
    const tick = await runJobsTick();
    expect(Number(tick.results.publishedMessages)).toBeGreaterThanOrEqual(1);
    await waitFor(async () => {
      const row = await db.message.findUnique({ where: { id: scheduled.id } });
      return row?.publishedAt ? row : null;
    });
    const published = await db.message.findUniqueOrThrow({ where: { id: scheduled.id } });
    expect(published.publishedAt).not.toBeNull();
  });

  test("searches across messages and navigates to the hit", async ({ page }) => {
    const me = await createUser({ prefix: "srchme", displayName: "Search Owner" });
    const peer = await createUser({ prefix: "srchpeer", displayName: "Search Peer" });
    const convId = await createPrivateConversation(me.id, peer.id, "Search Chat");
    const peerToken = (await sessionFor(peer.id)).token;
    const marker = unique("needle");
    await sendMessageAs(peerToken, convId, `A unique ${marker} message`);
    await openWorkspace(page, me.id);

    // People search.
    const search = page.getByRole("searchbox").or(page.getByLabel("Search messages and people"));
    await search.first().fill(peer.username);
    await expect(page.getByText("People", { exact: true })).toBeVisible();
    await expect(page.locator("button").filter({ hasText: `@${peer.username}` }).last()).toBeVisible();

    // Message search.
    await search.first().fill(marker);
    await expect(page.getByText("Messages", { exact: true })).toBeVisible();
    await page.locator("button").filter({ hasText: marker }).last().click();
    await expect(page.locator("header h2")).toHaveText("Search Chat");
    await expect(bubble(page, marker)).toBeVisible();
    expect(await db.message.findFirst({ where: { content: { contains: marker } } })).not.toBeNull();
  });

  test("archive, mute, report, invite link and leave work from the conversation menu; members can be managed", async ({ page }) => {
    const owner = await createUser({ prefix: "menume", displayName: "Group Owner" });
    const member1 = await createUser({ prefix: "memone", displayName: "Member One" });
    const member2 = await createUser({ prefix: "memtwo", displayName: "Member Two" });
    const title = unique("Manage Group");
    const groupId = await createGroupConversation(owner.id, {
      title,
      memberIds: [member1.id, member2.id],
    });
    await openWorkspace(page, owner.id);
    await listChatButton(page, title).click();
    await expect(page.locator("header h2")).toHaveText(title);

    // Invite link creation.
    let menu = await openMenu(page);
    await menu.getByRole("button", { name: /Invite link/ }).click();
    const inviteEl = page.getByTestId("invite-url");
    await expect(inviteEl).toBeVisible();
    const inviteUrl = (await inviteEl.textContent())!.trim();
    expect(inviteUrl).toContain("/join/");
    const inviteToken = inviteUrl.split("/join/")[1]!;
    expect(await db.groupInvitation.count({ where: { token: inviteToken, conversationId: groupId } })).toBe(1);

    // Member promotion and removal.
    const row1 = menu.locator("div").filter({ hasText: member1.displayName }).filter({ has: page.getByRole("button", { name: "Make admin" }) }).last();
    await row1.getByRole("button", { name: "Make admin" }).click();
    await expect
      .poll(async () => (await db.conversationMember.findFirst({ where: { conversationId: groupId, userId: member1.id } }))?.role, {
        timeout: 5000,
      })
      .toBe("ADMIN");
    await menu.getByRole("button", { name: `Revoke admin`, exact: true }).click();
    await expect
      .poll(async () => (await db.conversationMember.findFirst({ where: { conversationId: groupId, userId: member1.id } }))?.role, {
        timeout: 5000,
      })
      .toBe("MEMBER");

    await menu.getByRole("button", { name: `Remove member ${member2.displayName}`, exact: true }).click();
    await expect
      .poll(async () => (await db.conversationMember.findFirst({ where: { conversationId: groupId, userId: member2.id } }))?.leftAt, {
        timeout: 5000,
      })
      .not.toBeNull();
    await expect(menu.getByText(member2.displayName)).toHaveCount(0);

    // Report conversation.
    await menu.getByRole("button", { name: "Report", exact: true }).click();
    await expect(menu.getByRole("status")).toHaveText("Report sent");
    expect(await db.report.count({ where: { reporterId: owner.id, targetType: "CONVERSATION", targetId: groupId } })).toBe(1);

    // Mute then unmute.
    await menu.getByRole("button", { name: "Mute", exact: true }).click();
    await expect
      .poll(async () => (await db.conversationMember.findFirst({ where: { conversationId: groupId, userId: owner.id } }))?.muted, {
        timeout: 5000,
      })
      .toBe(true);
    menu = await openMenu(page);
    await expect(menu.getByRole("button", { name: "Unmute", exact: true })).toBeVisible();
    await menu.getByRole("button", { name: "Unmute", exact: true }).click();
    await expect
      .poll(async () => (await db.conversationMember.findFirst({ where: { conversationId: groupId, userId: owner.id } }))?.muted, {
        timeout: 5000,
      })
      .toBe(false);

    // Archive: disappears from All Chats, can be viewed via the Archive toggle, then unarchived.
    menu = await openMenu(page);
    await menu.getByRole("button", { name: "Archive", exact: true }).click();
    await expect(listChatButton(page, title)).toHaveCount(0);
    await expect
      .poll(async () => (await db.conversationMember.findFirst({ where: { conversationId: groupId, userId: owner.id } }))?.archived, {
        timeout: 5000,
      })
      .toBe(true);
    await page.getByRole("button", { name: "Archive", exact: true }).click();
    await expect(listChatButton(page, title)).toBeVisible();
    await listChatButton(page, title).click();
    menu = await openMenu(page);
    await expect(menu.getByRole("button", { name: "Unarchive", exact: true })).toBeVisible();
    await menu.getByRole("button", { name: "Unarchive", exact: true }).click();
    await expect
      .poll(async () => (await db.conversationMember.findFirst({ where: { conversationId: groupId, userId: owner.id } }))?.archived, {
        timeout: 5000,
      })
      .toBe(false);

    // Leave.
    menu = await openMenu(page);
    await menu.getByRole("button", { name: "Leave", exact: true }).click();
    await expect
      .poll(async () => (await db.conversationMember.findFirst({ where: { conversationId: groupId, userId: owner.id } }))?.leftAt, {
        timeout: 5000,
      })
      .not.toBeNull();
    await expect(page.getByText("No conversation selected")).toBeVisible();
    await expect(listChatButton(page, title)).toHaveCount(0);
  });

  test("contacts dialog can search, add, block, unblock, message and remove a contact", async ({ page }) => {
    const me = await createUser({ prefix: "ctme", displayName: "Contacts Owner" });
    const peer = await createUser({ prefix: "ctpeer", displayName: "Contacts Peer" });
    await openWorkspace(page, me.id);

    await page.getByRole("button", { name: "Contacts", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Contacts" });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel("Search messages and people").fill(peer.username);
    const addBtn = dialog.getByRole("button", { name: "Add", exact: true });
    await expect(addBtn).toBeVisible();
    await addBtn.click();
    const contactRow = dialog.getByTestId("contact-row").filter({ hasText: peer.displayName });
    await expect(contactRow).toBeVisible();

    // Block -> shows in blocked users.
    await contactRow.getByRole("button", { name: `Block ${peer.displayName}` }).click();
    const blockedRow = dialog.getByTestId("blocked-row").filter({ hasText: peer.displayName });
    await expect(blockedRow).toBeVisible();
    expect(await db.blockedUser.count({ where: { blockerId: me.id, blockedId: peer.id } })).toBe(1);

    // Unblock -> blocked list clears.
    await blockedRow.getByRole("button", { name: "Unblock", exact: true }).click();
    await expect(blockedRow).toHaveCount(0);
    expect(await db.blockedUser.count({ where: { blockerId: me.id, blockedId: peer.id } })).toBe(0);

    // Open a private chat from the contact row.
    await contactRow.getByRole("button", { name: `Message ${peer.displayName}` }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator("header h2")).toHaveText(peer.displayName);
    await expect(composer(page)).toBeVisible();

    // Remove the contact.
    await page.getByRole("button", { name: "Contacts", exact: true }).click();
    const dialog2 = page.getByRole("dialog", { name: "Contacts" });
    const contactRow2 = dialog2.getByTestId("contact-row").filter({ hasText: peer.displayName });
    await expect(contactRow2).toBeVisible();
    await contactRow2.getByRole("button", { name: `Remove ${peer.displayName}` }).click();
    await expect(contactRow2).toHaveCount(0);
    expect(await db.contact.count({ where: { ownerId: me.id, contactId: peer.id } })).toBe(0);
  });

  test("blocked users cannot start a new conversation and calls section reports unavailable", async ({ page }) => {
    const me = await createUser({ prefix: "blkme", displayName: "Block Owner" });
    const peer = await createUser({ prefix: "blkpeer", displayName: "Block Peer" });
    const myToken = (await sessionFor(me.id)).token;
    await apiAs(myToken, "POST", "/api/contacts", { action: "block", userId: peer.id });
    const token = (await sessionFor(peer.id)).token;
    const attempt = await fetch(`${process.env.E2E_BASE || "http://localhost:3105"}/api/conversations`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: `nova_session=${token}` },
      body: JSON.stringify({ type: "PRIVATE", peerUserId: me.id }),
    });
    expect(attempt.status).toBe(403);
    const body = (await attempt.json()) as { error?: { code?: string } };
    expect(body.error?.code).toBe("blocked");

    await openWorkspace(page, me.id);
    await page.getByRole("button", { name: "Calls", exact: true }).click();
    await expect(page.getByText("Voice and video calls are not enabled in this deployment.").first()).toBeVisible();
    await expect(page.getByText("Calls", { exact: true }).first()).toBeVisible();
    expect(peer.id).toBeTruthy();
  });
});
