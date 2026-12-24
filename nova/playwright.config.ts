import { defineConfig, devices } from "@playwright/test";

const port = process.env.E2E_PORT || "3105";
const baseURL = `http://localhost:${port}`;
// Local runs use the installed Google Chrome (no browser download needed).
// CI sets PLAYWRIGHT_CHANNEL=chromium and installs Playwright's bundled Chromium.
const browserChannel = process.env.PLAYWRIGHT_CHANNEL === "chromium" ? undefined : "chrome";

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [["list"]],
  use: {
    baseURL,
    ...(browserChannel ? { channel: browserChannel } : {}),
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "off",
  },
  projects: [
    {
      name: "chrome",
      use: {
        ...devices["Desktop Chrome"],
        ...(browserChannel ? { channel: browserChannel } : {}),
      },
    },
  ],
  webServer: {
    command: "node tests/e2e/start-server.mjs",
    url: `${baseURL}/api/health`,
    reuseExistingServer: false,
    timeout: 180_000,
    stdout: "pipe",
    stderr: "pipe",
  },
});
