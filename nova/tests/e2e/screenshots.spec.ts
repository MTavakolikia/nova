import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import {
  test,
  expect,
  createUser,
  openWorkspace,
  createPrivateConversation,
  sendChatMessage,
} from "./helpers";

const OUT_DIR = resolve(process.cwd(), "docs", "screenshots");

/**
 * Deterministic product screenshot capture (documentation evidence, not a
 * pixel-baseline visual regression suite). Landing is captured logged-out;
 * workspace shots use freshly seeded PostgreSQL fixtures via E2E helpers.
 */
test.describe("documentation screenshots", () => {
  test("captures landing, workspace, structured messages and appearance settings", async ({ page }) => {
    mkdirSync(OUT_DIR, { recursive: true });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/", { waitUntil: "networkidle" });
    await page.screenshot({ path: resolve(OUT_DIR, "landing-desktop.png"), fullPage: true });

    const me = await createUser({ prefix: "shotme", displayName: "Screenshot Owner" });
    const peer = await createUser({ prefix: "shotpeer", displayName: "Screenshot Peer" });
    await createPrivateConversation(me.id, peer.id, "Screenshot Chat");
    await openWorkspace(page, me.id);
    await page.getByRole("button", { name: new RegExp(peer.displayName) }).first().click();

    await sendChatMessage(page, "Hello **Nova** — _rich_ `entities` and [safe link](https://example.com)");
    await expect(page.locator("strong", { hasText: "Nova" })).toBeVisible();

    await page.getByRole("button", { name: "Create poll" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByTestId("structured-question").fill("Which motion mode do you use?");
    await dialog.getByTestId("structured-option-0").fill("Balanced");
    await dialog.getByTestId("structured-option-1").fill("Minimal");
    await dialog.getByTestId("structured-submit").click();
    await expect(page.getByText("Which motion mode do you use?")).toBeVisible();
    await page.getByRole("button", { name: /Balanced — 0 votes/ }).click();
    await expect(page.getByText("1 votes").first()).toBeVisible();

    await page.getByRole("button", { name: "Create checklist" }).click();
    const checklistDialog = page.getByRole("dialog");
    await checklistDialog.getByTestId("structured-checklist-title").fill("Release checklist");
    await checklistDialog.getByTestId("structured-checklist-items").fill("Run typecheck\nRun tests\nBuild");
    await checklistDialog.getByTestId("structured-submit").click();
    await expect(page.getByText("Release checklist")).toBeVisible();
    await page.getByRole("checkbox").last().click();
    await expect(page.getByText("1/3")).toBeVisible();

    await page.screenshot({ path: resolve(OUT_DIR, "workspace-structured-messages-desktop.png"), fullPage: false });

    await page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("tab", { name: "Appearance" }).click();
    await expect(page.getByTestId("animation-control-center")).toBeVisible();
    await page.screenshot({ path: resolve(OUT_DIR, "settings-appearance-motion-desktop.png"), fullPage: true });

    // Mobile landing capture with the same deterministic build.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/", { waitUntil: "networkidle" });
    await page.screenshot({ path: resolve(OUT_DIR, "landing-mobile.png"), fullPage: true });
  });
});
