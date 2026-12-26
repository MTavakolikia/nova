import { test, expect, createUser, openWorkspace, db } from "./helpers";

function openSettings(page: import("@playwright/test").Page) {
  return page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", { name: "Settings", exact: true }).click();
}

async function openAppearance(page: import("@playwright/test").Page) {
  await openSettings(page);
  await page.getByRole("tab", { name: "Appearance" }).click();
  await expect(page.getByTestId("animation-control-center")).toBeVisible();
}

function prefsOf(userId: string) {
  return db.user
    .findUniqueOrThrow({ where: { id: userId }, select: { prefsJson: true } })
    .then((row) => (row.prefsJson ?? {}) as Record<string, unknown>);
}

test.describe("animation control center and appearance", () => {
  test("global modes, category overrides and per-animation overrides apply instantly and persist", async ({ page }) => {
    const user = await createUser({ prefix: "motionctl", displayName: "Motion Owner" });
    await openWorkspace(page, user.id);
    await openAppearance(page);

    // Defaults: Balanced mode is active and applied to <html>.
    await expect(page.getByTestId("motion-mode-balanced")).toHaveAttribute("aria-checked", "true");
    await expect
      .poll(() => page.evaluate(() => document.documentElement.getAttribute("data-motion-mode")))
      .toBe("balanced");
    expect(await page.evaluate(() => document.documentElement.getAttribute("data-motion-enabled"))).toBe("true");

    // Switch to Minimal: decorative switches off immediately, messaging stays on.
    await page.getByTestId("motion-mode-minimal").click();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.getAttribute("data-motion-mode")))
      .toBe("minimal");
    expect(await page.evaluate(() => document.documentElement.getAttribute("data-motion-decorative"))).toBe("off");
    expect(await page.evaluate(() => document.documentElement.getAttribute("data-motion-messaging"))).toBe("on");
    await expect(page.getByTestId("motion-category-effective-decorative")).toHaveText("Off");
    await expect(page.getByTestId("motion-preview")).toBeVisible();
    await expect
      .poll(() => page.getByTestId("motion-preview").evaluate((el) => getComputedStyle(el).animationName))
      .toContain("nova-message-enter");

    // Preview replays without a reload.
    await page.getByRole("button", { name: "Preview motion" }).click();
    await expect(page.getByTestId("motion-preview")).toBeVisible();

    // Persisted to the account (server prefs), including normalized defaults.
    await expect
      .poll(async () => {
        const motion = (await prefsOf(user.id)).motion as { mode?: string } | undefined;
        return motion?.mode;
      })
      .toBe("minimal");

    // Category override: enable decorative independently of Minimal.
    await page.getByLabel("Decorative", { exact: true }).selectOption("on");
    await expect
      .poll(() => page.evaluate(() => document.documentElement.getAttribute("data-motion-decorative")))
      .toBe("on");
    await expect(page.getByTestId("motion-category-effective-decorative")).toHaveText("On");

    // Per-feature override: turn "Particles" off inside an enabled category.
    await page.getByTestId("motion-category-decorative").locator("summary").click();
    await page.getByLabel("Particles", { exact: true }).selectOption("off");
    await expect
      .poll(async () => {
        const motion = (await prefsOf(user.id)).motion as {
          categories?: Record<string, string>;
          features?: Record<string, string>;
        };
        return { decorative: motion.categories?.decorative, particles: motion.features?.particles };
      })
      .toEqual({ decorative: "on", particles: "off" });

    // Category reset clears that category's override and feature overrides only.
    await page.getByRole("button", { name: "Reset to defaults: Decorative" }).click();
    await expect
      .poll(async () => {
        const motion = (await prefsOf(user.id)).motion as {
          mode?: string;
          categories?: Record<string, string>;
          features?: Record<string, string>;
        };
        return { mode: motion.mode, decorative: motion.categories?.decorative, particles: motion.features?.particles };
      })
      .toEqual({ mode: "minimal", decorative: "inherit", particles: undefined });

    // Global No Animations turns everything off; functional controls still work.
    await page.getByTestId("motion-mode-none").click();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.getAttribute("data-motion-enabled")))
      .toBe("false");
    expect(await page.evaluate(() => document.documentElement.getAttribute("data-motion-decorative"))).toBe("off");
    const durationSeconds = await page
      .getByTestId("motion-preview")
      .evaluate((el) => parseFloat(getComputedStyle(el).animationDuration));
    expect(durationSeconds).toBeLessThan(0.001);
    await expect
      .poll(async () => ((await prefsOf(user.id)).motion as { mode?: string } | undefined)?.mode)
      .toBe("none");

    // Server prefs survive a reload (cross-session persistence path).
    await page.reload();
    await expect(page.getByRole("navigation", { name: "Main navigation" })).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.getAttribute("data-motion-mode")))
      .toBe("none");
    await openAppearance(page);
    await expect(page.getByTestId("motion-mode-none")).toHaveAttribute("aria-checked", "true");

    // Reset to defaults returns to Balanced and removes stored overrides.
    await page.getByRole("button", { name: "Reset to defaults", exact: true }).click();
    await expect(page.getByTestId("motion-mode-balanced")).toHaveAttribute("aria-checked", "true");
    await expect
      .poll(() => page.evaluate(() => document.documentElement.getAttribute("data-motion-mode")))
      .toBe("balanced");
    await expect
      .poll(async () => {
        const motion = (await prefsOf(user.id)).motion as { mode?: string; features?: Record<string, string> };
        return { mode: motion?.mode, features: motion?.features };
      })
      .toEqual({ mode: "balanced", features: {} });
  });

  test("OS reduced motion overrides preferences live and shows a notice", async ({ page }) => {
    const user = await createUser({ prefix: "motionos", displayName: "Motion OS" });
    await openWorkspace(page, user.id);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await openAppearance(page);
    await page.getByTestId("motion-mode-full").click();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.getAttribute("data-motion-mode")))
      .toBe("full");

    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.getAttribute("data-motion-mode")))
      .toBe("none");
    expect(await page.evaluate(() => document.documentElement.getAttribute("data-motion-reduced"))).toBe("true");
    expect(await page.evaluate(() => document.documentElement.getAttribute("data-motion-enabled"))).toBe("false");
    await expect(page.getByTestId("motion-reduced-notice")).toBeVisible();
    // The preference itself is preserved for when reduced-motion is turned off.
    await expect(page.getByTestId("motion-mode-full")).toHaveAttribute("aria-checked", "true");

    await page.emulateMedia({ reducedMotion: "no-preference" });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.getAttribute("data-motion-mode")))
      .toBe("full");
    await expect(page.getByTestId("motion-reduced-notice")).toHaveCount(0);
  });

  test("decorative animations pause while the tab is hidden", async ({ page }) => {
    const user = await createUser({ prefix: "motionvis", displayName: "Motion Visibility" });
    await openWorkspace(page, user.id);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.getAttribute("data-motion-hidden")))
      .toBe("false");

    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.getAttribute("data-motion-hidden")))
      .toBe("true");

    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.getAttribute("data-motion-hidden")))
      .toBe("false");
  });

  test("appearance accent, density and font size apply immediately, sync and reset", async ({ page }) => {
    const user = await createUser({ prefix: "lookprefs", displayName: "Look Prefs" });
    await openWorkspace(page, user.id);
    await openAppearance(page);

    await page.getByTestId("accent-emerald").click();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.getAttribute("data-accent")))
      .toBe("emerald");
    await expect(page.getByTestId("accent-emerald")).toHaveAttribute("aria-pressed", "true");
    const accentColor = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue("--accent").trim().toLowerCase()
    );
    expect(accentColor).toBe("#059669");

    const densityGroup = page.getByRole("group", { name: "Message density" });
    await densityGroup.getByRole("button", { name: "Compact" }).click();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.getAttribute("data-density")))
      .toBe("compact");

    const fontGroup = page.getByRole("group", { name: "Font size" });
    await fontGroup.getByRole("button", { name: "Large" }).click();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.getAttribute("data-font-size")))
      .toBe("large");

    await expect
      .poll(async () => (await prefsOf(user.id)).appearance)
      .toEqual({ accent: "emerald", density: "compact", fontSize: "large" });

    // Server-synced appearance re-applies after a reload.
    await page.reload();
    await expect(page.getByRole("navigation", { name: "Main navigation" })).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(() => ({
          accent: document.documentElement.getAttribute("data-accent"),
          density: document.documentElement.getAttribute("data-density"),
          fontSize: document.documentElement.getAttribute("data-font-size"),
        }))
      )
      .toEqual({ accent: "emerald", density: "compact", fontSize: "large" });

    await openAppearance(page);
    await page.getByRole("button", { name: "Reset appearance" }).click();
    await expect
      .poll(() =>
        page.evaluate(() => ({
          accent: document.documentElement.getAttribute("data-accent"),
          density: document.documentElement.getAttribute("data-density"),
          fontSize: document.documentElement.getAttribute("data-font-size"),
        }))
      )
      .toEqual({ accent: "indigo", density: "comfortable", fontSize: "medium" });
    await expect
      .poll(async () => (await prefsOf(user.id)).appearance)
      .toEqual({ accent: "indigo", density: "comfortable", fontSize: "medium" });
  });
});
