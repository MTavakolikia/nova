/**
 * Test database URL resolution shared by Vitest and Playwright.
 *
 * Tests NEVER use the development/production database. They use a dedicated
 * isolated PostgreSQL database:
 *   - TEST_DATABASE_URL when set (vitest / unit + integration + security tests)
 *   - E2E_DATABASE_URL when set (Playwright end-to-end tests)
 *   - otherwise derived from DATABASE_URL by appending `_test` / `_e2e`
 *     (e.g. postgresql://nova:***@localhost:5432/nova -> .../nova_test).
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parsePostgresUrl } from "../server/runtime-config.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
let dotEnvLoaded = false;

function loadDotEnvOnce() {
  if (dotEnvLoaded) return;
  dotEnvLoaded = true;
  try {
    const raw = readFileSync(resolve(root, ".env"), "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith("#")) continue;
      const eq = t.indexOf("=");
      if (eq === -1) continue;
      const key = t.slice(0, eq).trim();
      if (!key || process.env[key] !== undefined) continue;
      let val = t.slice(eq + 1).trim();
      if (val.startsWith('"') || val.startsWith("'")) {
        const q = val[0];
        const end = val.indexOf(q, 1);
        if (end !== -1) val = val.slice(1, end);
      } else {
        const hash = val.search(/\s#/u);
        if (hash !== -1) val = val.slice(0, hash).trim();
      }
      process.env[key] = val;
    }
  } catch {
    // Ambient environment only.
  }
}

/**
 * @param {"test"|"e2e"} kind
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string} validated PostgreSQL URL for the isolated test database
 */
export function deriveTestDatabaseUrl(kind, env = process.env) {
  loadDotEnvOnce();
  const suffix = kind === "e2e" ? "_e2e" : "_test";
  const explicitKey = kind === "e2e" ? "E2E_DATABASE_URL" : "TEST_DATABASE_URL";
  const explicit = env[explicitKey];
  if (typeof explicit === "string" && explicit.trim().length > 0) {
    return parsePostgresUrl(explicit.trim(), explicitKey).toString();
  }
  const base = parsePostgresUrl(env.DATABASE_URL, "DATABASE_URL");
  const current = decodeURIComponent(base.pathname.replace(/^\/+/, ""));
  const targetDb = current.endsWith(suffix) ? current : `${current}${suffix}`;
  base.pathname = `/${targetDb}`;
  return base.toString();
}
