import { test, expect, createUser, openWorkspace, uiLogin, expectLoggedInWorkspace, db } from "./helpers";

test.describe("smoke", () => {
  test("DB helper creates users and workspace loads with live WS", async ({ page }) => {
    const user = await createUser({ prefix: "smoke", displayName: "Smoke Tester" });
    const found = await db.user.findUnique({ where: { id: user.id } });
    expect(found?.email).toBe(user.email);

    await openWorkspace(page, user.id);
    await expect(page.getByTitle(user.username)).toBeVisible();
    await expect(page.getByRole("heading", { name: "No conversation selected" })).toBeVisible();
  });

  test("login via UI with seeded user", async ({ page }) => {
    const user = await createUser({ prefix: "uismoke", displayName: "UI Smoke" });
    await uiLogin(page, user.email, user.password);
    await expectLoggedInWorkspace(page);
  });
});
