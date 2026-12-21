import { execSync } from "node:child_process";
import { resolve } from "node:path";

/**
 * Test environment setup.
 *  - Isolated SQLite test database (prisma/test.db), schema-pushed before runs.
 *  - Deterministic encryption key.
 *  - Env is set BEFORE any module that instantiates the Prisma client loads.
 */
(process.env as { NODE_ENV?: string }).NODE_ENV = "test";
process.env.DATABASE_URL = "file:./test.db";
process.env.SERVER_ENCRYPTION_KEY = "test_encryption_key_for_vitest_only_0123456789abcdef";
process.env.STORAGE_DRIVER = "local";
process.env.STORAGE_LOCAL_DIR = "./data/test-uploads";
process.env.APP_URL = "http://localhost:3000";

execSync("npx prisma db push --skip-generate --force-reset", {
  cwd: resolve(__dirname, ".."),
  env: { ...process.env, DATABASE_URL: "file:./test.db" },
  stdio: "pipe",
});
