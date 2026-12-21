import { execSync } from "node:child_process";
import { resolve } from "node:path";

/**
 * Vitest global setup — runs ONCE per test invocation, before any worker.
 *
 * Pushing/resetting the shared SQLite test database here (rather than in the
 * per-file setupFiles hook) avoids concurrent `--force-reset` runs from
 * parallel test files, which caused `database is locked` / missing-table
 * races on Windows and CI.
 */
export default function globalSetup() {
  const root = resolve(__dirname, "..");
  execSync("npx prisma db push --skip-generate --force-reset", {
    cwd: root,
    env: { ...process.env, NODE_ENV: "test", DATABASE_URL: "file:./test.db" },
    stdio: "pipe",
    shell: process.platform === "win32" ? process.env.ComSpec ?? "cmd.exe" : "/bin/sh",
  });
}
