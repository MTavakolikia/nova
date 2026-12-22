import {
  test,
  expect,
  createUser,
  openWorkspace,
  uiLogin,
  expectLoggedInWorkspace,
  db,
  waitForEmail,
  linkFromEmail,
  totpFor,
  unique,
  sessionFor,
} from "./helpers";

test.describe("authentication", () => {
  test("anonymous visitors land on login and /app is protected", async ({ page }) => {
    await page.goto("/app");
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();

    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
  });

  test("login rejects invalid credentials and accepts valid credentials", async ({ page }) => {
    const user = await createUser({ prefix: "login", displayName: "Login User" });

    await uiLogin(page, user.email, "WrongPassword!123");
    await expect(page.getByRole("alert").filter({ hasText: "Invalid credentials" })).toBeVisible();
    await expect(page).toHaveURL(/\/login/);

    await uiLogin(page, user.email, user.password);
    await expectLoggedInWorkspace(page);
    await expect(page.getByTitle(user.username)).toBeVisible();
  });

  test("login accepts username as identifier and honors safe next redirect", async ({ page }) => {
    const user = await createUser({ prefix: "next" });

    await page.goto("/login?next=/app");
    await page.getByLabel("Email or username").fill(user.username);
    await page.getByLabel("Password", { exact: true }).fill(user.password);
    await page.getByRole("button", { name: "Log in" }).click();
    await expectLoggedInWorkspace(page);
    await expect(page).toHaveURL(/\/app$/);

    // Log out then verify an unsafe absolute next parameter is ignored.
    await page.getByRole("button", { name: "Log out" }).click();
    await expect(page).toHaveURL(/\/login$/);
    await page.goto("/login?next=//evil.example/phish");
    await page.getByLabel("Email or username").fill(user.email);
    await page.getByLabel("Password", { exact: true }).fill(user.password);
    await page.getByRole("button", { name: "Log in" }).click();
    await expectLoggedInWorkspace(page);
    await expect(page).toHaveURL(/\/app$/);
  });

  test("registration creates an unverified account and the emailed link verifies it", async ({ page }) => {
    const suffix = unique("reg");
    const email = `${suffix}@e2e.test`;
    const username = suffix;
    const password = "RegisterPass!234";

    await page.goto("/register");
    await page.getByLabel("Display name").fill("Registered Person");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Username").fill(username);
    await page.getByLabel(/^Password/).fill(password);
    await page.getByRole("button", { name: "Create account" }).click();
    await expectLoggedInWorkspace(page);

    const created = await db.user.findUniqueOrThrow({ where: { email } });
    expect(created.emailVerified).toBeNull();
    expect(created.username).toBe(username);

    // Open profile settings: unverified banner should be present.
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await expect(page.getByText("Email not verified")).toBeVisible();

    const emailMsg = await waitForEmail(email, "/verify-email");
    const verifyLink = linkFromEmail(emailMsg, "/verify-email");
    await page.goto(verifyLink.pathname + verifyLink.search);
    await expect(page.getByText("Your email has been verified.")).toBeVisible();

    const verified = await db.user.findUniqueOrThrow({ where: { id: created.id } });
    expect(verified.emailVerified).not.toBeNull();

    // Reusing the single-use link must fail.
    await page.goto(verifyLink.pathname + verifyLink.search);
    await expect(page.getByText("This verification link is invalid or has expired.")).toBeVisible();
  });

  test("unverified user can resend the verification email from settings", async ({ page }) => {
    const user = await createUser({ prefix: "resend", emailVerified: false });
    await openWorkspace(page, user.id);
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await expect(page.getByText("Email not verified")).toBeVisible();
    const before = (await import("./helpers")).readEmails().filter((e) => e.to === user.email).length;
    await page.getByRole("button", { name: "Resend verification email" }).click();
    await expect(page.getByRole("status")).toContainText("Verification email sent");
    // Wait for a fresh email with a token.
    await expect
      .poll(async () => (await import("./helpers")).readEmails().filter((e) => e.to === user.email).length, {
        timeout: 10_000,
      })
      .toBeGreaterThan(before);
    const emailMsg = await waitForEmail(user.email, "/verify-email");
    expect(emailMsg.text).toContain("/verify-email?token=");
  });

  test("forgot password issues a reset link and the new password works", async ({ page }) => {
    const user = await createUser({ prefix: "reset" });
    const newPassword = "BrandNewPass!456";

    await page.goto("/forgot-password");
    await page.getByLabel("Email").fill(user.email);
    await page.getByRole("button", { name: "Send reset link" }).click();
    await expect(page.getByText(/If an account exists for this address/)).toBeVisible();

    const emailMsg = await waitForEmail(user.email, "/reset-password");
    const resetLink = linkFromEmail(emailMsg, "/reset-password");

    await page.goto(resetLink.pathname + resetLink.search);
    await page.getByLabel("Password", { exact: true }).fill(newPassword);
    await page.getByRole("button", { name: "Reset password" }).click();
    await expect(page).toHaveURL(/\/login$/);

    // Old password no longer works.
    await uiLogin(page, user.email, user.password);
    await expect(page.getByRole("alert").filter({ hasText: "Invalid credentials" })).toBeVisible();

    await uiLogin(page, user.email, newPassword);
    await expectLoggedInWorkspace(page);
  });

  test("two-factor authentication enroll, login challenge, and disable", async ({ page }) => {
    const user = await createUser({ prefix: "tfa" });
    await openWorkspace(page, user.id);

    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("tab", { name: "Security" }).click();
    await expect(page.getByText("Active sessions").or(page.getByText("Active Sessions"))).toBeVisible();

    const enableButton = page.getByRole("button", { name: "Enable 2FA", exact: true });
    await enableButton.click();
    const secret = (await page.getByTestId("totp-secret").textContent())!.trim();
    expect(secret.length).toBeGreaterThan(10);
    const code = totpFor(secret);
    await page.getByLabel("TOTP code").fill(code);
    await page.getByRole("button", { name: "Enable 2FA", exact: true }).click();
    await expect(page.getByText("Recovery codes (save them now)")).toBeVisible();
    const twoFa = await db.twoFactorSecret.findUniqueOrThrow({ where: { userId: user.id } });
    expect(twoFa.enabled).toBe(true);

    // Log out and confirm login requires the code.
    await page.getByRole("button", { name: "Log out" }).click();
    await expect(page).toHaveURL(/\/login$/);
    await uiLogin(page, user.email, user.password);
    await expect(page.getByRole("alert").filter({ hasText: "Invalid credentials" })).toBeVisible();
    const freshCode = totpFor(secret);
    await uiLogin(page, user.email, user.password, freshCode);
    await expectLoggedInWorkspace(page);

    // Disable 2FA with a valid code.
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("tab", { name: "Security" }).click();
    await page.getByLabel("TOTP code").fill(totpFor(secret));
    await page.getByRole("button", { name: "Disable 2FA", exact: true }).click();
    await expect(page.getByRole("button", { name: "Enable 2FA", exact: true })).toBeVisible();
    const removed = await db.twoFactorSecret.findUnique({ where: { userId: user.id } });
    expect(removed).toBeNull();
  });

  test("logout revokes the session server-side", async ({ page }) => {
    const user = await createUser({ prefix: "logout" });
    const { token } = await sessionFor(user.id);
    const second = await sessionFor(user.id);
    await loginAsCookie(page, token);
    await page.goto("/app");
    await expectLoggedInWorkspace(page);

    await page.getByRole("button", { name: "Log out" }).click();
    await expect(page).toHaveURL(/\/login$/);
    const r1 = await fetch(`${process.env.E2E_BASE || "http://localhost:3105"}/api/auth/me`, {
      headers: { cookie: `nova_session=${token}` },
    });
    expect(r1.status).toBe(401);
    // Second session remains valid until explicitly revoked.
    const r2 = await fetch(`${process.env.E2E_BASE || "http://localhost:3105"}/api/auth/me`, {
      headers: { cookie: `nova_session=${second.token}` },
    });
    expect(r2.status).toBe(200);

    await page.goto("/app");
    await expect(page).toHaveURL(/\/login$/);
  });
});

async function loginAsCookie(page: import("@playwright/test").Page, token: string) {
  const base = process.env.E2E_BASE || "http://localhost:3105";
  await page.context().addCookies([{ name: "nova_session", value: token, httpOnly: true, sameSite: "Lax", url: new URL(base).origin }]);
}
