/**
 * Per-file test environment setup.
 *
 * Sets deterministic env BEFORE any module that instantiates the Prisma client
 * loads. The test database schema is created once in tests/global-setup.ts;
 * do NOT reset it here (test files share one SQLite database).
 */
(process.env as { NODE_ENV?: string }).NODE_ENV = "test";
process.env.DATABASE_URL = "file:./test.db";
process.env.SERVER_ENCRYPTION_KEY = "test_encryption_key_for_vitest_only_0123456789abcdef";
process.env.STORAGE_DRIVER = "local";
process.env.STORAGE_LOCAL_DIR = "./data/test-uploads";
process.env.APP_URL = "http://localhost:3000";
