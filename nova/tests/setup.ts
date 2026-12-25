/**
 * Per-file test environment setup.
 *
 * Sets deterministic env BEFORE any module that instantiates the Prisma client
 * loads. The isolated PostgreSQL test database schema is reset/migrated once in
 * tests/global-setup.ts; do NOT reset it here (test files share one test DB).
 */
import { deriveTestDatabaseUrl } from "./test-db-url.mjs";

(process.env as { NODE_ENV?: string }).NODE_ENV = "test";
const testUrl = deriveTestDatabaseUrl("test");
process.env.DATABASE_URL = testUrl;
process.env.DIRECT_URL = testUrl;
process.env.SERVER_ENCRYPTION_KEY = "test_encryption_key_for_vitest_only_0123456789abcdef";
process.env.STORAGE_DRIVER = "local";
process.env.STORAGE_LOCAL_DIR = "./data/test-uploads";
process.env.APP_URL = "http://localhost:3000";
