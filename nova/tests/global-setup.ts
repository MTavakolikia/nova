import { execSync } from "node:child_process";
import { resolve } from "node:path";
import { deriveTestDatabaseUrl } from "./test-db-url.mjs";

/**
 * Vitest global setup — runs ONCE per test invocation, before any worker.
 *
 * Resets and migrates the isolated PostgreSQL test database (TEST_DATABASE_URL
 * or DATABASE_URL with `_test` appended) using the same Prisma migrations as
 * production. The development database is never touched.
 */
export default function globalSetup() {
  const root = resolve(__dirname, "..");
  const testUrl = deriveTestDatabaseUrl("test");
  execSync("npx prisma migrate reset --force --skip-generate --skip-seed", {
    cwd: root,
    env: { ...process.env, NODE_ENV: "test", DATABASE_URL: testUrl, DIRECT_URL: testUrl },
    stdio: "pipe",
    shell: process.platform === "win32" ? process.env.ComSpec ?? "cmd.exe" : "/bin/sh",
  });
}
