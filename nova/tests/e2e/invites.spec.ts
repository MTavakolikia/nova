import {
  test,
  expect,
  createUser,
  createGroupConversation,
  createInviteViaApi,
  sessionFor,
  loginAs,
  openWorkspace,
  apiAs,
  serverApi,
  db,
  waitFor,
  unique,
  DEFAULT_PASSWORD,
} from "./helpers";

function logoutContextCookies(page: import("@playwright/test").Page) {
  return page.context().clearCookies();
}

test.describe("invite links", () => {
  test("anonymous visitor is sent to login and joins the group after authenticating", async ({ page }) => {
    const owner = await createUser({ prefix: "invown", displayName: "Invite Owner" });
    const joiner = await createUser({ prefix: "invjoin", displayName: "Invite Joiner" });
    const title = unique("Invite Group");
    const groupId = await createGroupConversation(owner.id, { title });
    const ownerToken = (await sessionFor(owner.id, "Invite Owner API")).token;
    const invite = await createInviteViaApi(ownerToken, groupId, { maxUses: 1 });

    await page.goto(`/join/${invite.token}`);
    await expect(page).toHaveURL(/\/login\?next=/);
    const nextParam = new URL(page.url()).searchParams.get("next");
    expect(nextParam).toBe(`/join/${invite.token}`);

    await page.getByLabel("Email or username").fill(joiner.username);
    await page.getByLabel("Password", { exact: true }).fill(DEFAULT_PASSWORD);
    await page.getByRole("button", { name: "Log in" }).click();

    await expect(page).toHaveURL(new RegExp(`/app\\?chat=${groupId}`), { timeout: 15_000 });
    await expect(page.getByRole("navigation", { name: "Main navigation" })).toBeVisible();
    await expect(page.locator("header h2")).toHaveText(title);

    const member = await waitFor(() =>
      db.conversationMember.findUnique({
        where: { conversationId_userId: { conversationId: groupId, userId: joiner.id } },
      })
    );
    expect(member.leftAt).toBeNull();
    expect(member.role).toBe("MEMBER");
    const usedInvite = await db.groupInvitation.findUniqueOrThrow({ where: { id: invite.id } });
    expect(usedInvite.uses).toBe(1);
  });

  test("authenticated joins work for groups and channels and rejection cases show the invalid-link notice", async ({ page }) => {
    const owner = await createUser({ prefix: "invown2", displayName: "Invite Owner Two" });
    const groupJoiner = await createUser({ prefix: "grpjoin", displayName: "Group Joiner" });
    const channelJoiner = await createUser({ prefix: "chnjoin", displayName: "Channel Joiner" });
    const ownerToken = (await sessionFor(owner.id, "Invite Owner API 2")).token;

    // Group invite join redirects straight into the conversation.
    const groupTitle = unique("Direct Invite Group");
    const groupId = await createGroupConversation(owner.id, { title: groupTitle });
    const groupInvite = await createInviteViaApi(ownerToken, groupId);
    await openWorkspace(page, groupJoiner.id);
    await page.goto(`/join/${groupInvite.token}`);
    await expect(page).toHaveURL(new RegExp(`/app\\?chat=${groupId}`), { timeout: 15_000 });
    await expect(page.locator("header h2")).toHaveText(groupTitle);
    expect(
      await db.conversationMember.count({ where: { conversationId: groupId, userId: groupJoiner.id, leftAt: null } })
    ).toBe(1);

    // Channel joins use the subscriber role.
    const channelTitle = unique("Invite Channel");
    const channelId = await createGroupConversation(owner.id, { type: "CHANNEL", title: channelTitle });
    const channelInvite = await createInviteViaApi(ownerToken, channelId, { maxUses: 5, expiresInHours: 24 });
    await logoutContextCookies(page);
    await openWorkspace(page, channelJoiner.id);
    await page.goto(`/join/${channelInvite.token}`);
    await expect(page).toHaveURL(new RegExp(`/app\\?chat=${channelId}`), { timeout: 15_000 });
    await expect(page.locator("header h2")).toHaveText(channelTitle);
    const channelMember = await db.conversationMember.findUniqueOrThrow({
      where: { conversationId_userId: { conversationId: channelId, userId: channelJoiner.id } },
    });
    expect(channelMember.role).toBe("SUBSCRIBER");

    // Invalid token.
    const invalidUser = await createUser({ prefix: "invbad" });
    await logoutContextCookies(page);
    await loginAs(page, invalidUser.id);
    await page.goto("/join/thisdoesnotexist12345");
    const invalidNotice = page.locator('p[role="alert"]');
    await expect(invalidNotice).toHaveText(
      "This invite link is invalid, expired, or has reached its usage limit."
    );

    // Revoked invite.
    const revokedInvite = await createInviteViaApi(ownerToken, groupId);
    await apiAs(ownerToken, "DELETE", `/api/conversations/${groupId}/invite?token=${revokedInvite.token}`, {});
    await page.goto(`/join/${revokedInvite.token}`);
    await expect(invalidNotice).toHaveText(
      "This invite link is invalid, expired, or has reached its usage limit."
    );

    // Expired invite.
    const expiredInvite = await createInviteViaApi(ownerToken, groupId);
    await db.groupInvitation.update({
      where: { id: expiredInvite.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    await page.goto(`/join/${expiredInvite.token}`);
    await expect(invalidNotice).toHaveText(
      "This invite link is invalid, expired, or has reached its usage limit."
    );

    // Exhausted invite (single use already consumed by another member).
    const exhaustedInvite = await createInviteViaApi(ownerToken, groupId, { maxUses: 1 });
    const firstJoiner = await createUser({ prefix: "invused" });
    const firstJoinerToken = (await sessionFor(firstJoiner.id, "Invite Consumer")).token;
    await apiAs(firstJoinerToken, "POST", "/api/join", { token: exhaustedInvite.token });
    const exhaustedUser = await createUser({ prefix: "invfull" });
    await logoutContextCookies(page);
    await loginAs(page, exhaustedUser.id);
    await page.goto(`/join/${exhaustedInvite.token}`);
    await expect(invalidNotice).toHaveText(
      "This invite link is invalid, expired, or has reached its usage limit."
    );
    expect(
      await db.conversationMember.count({ where: { conversationId: groupId, userId: exhaustedUser.id } })
    ).toBe(0);

    // API-level rejection status for an exhausted token stays 410.
    const rejectUser = await createUser({ prefix: "invapi" });
    const rejectToken = (await sessionFor(rejectUser.id, "Invite API Reject")).token;
    const rejected = await serverApi("POST", "/api/join", { token: exhaustedInvite.token }, { token: rejectToken });
    expect(rejected.status).toBe(410);
  });
});
