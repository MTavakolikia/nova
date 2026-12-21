/**
 * Project-local env loader.
 *
 * Loads .env from the project root and gives repo-local values precedence
 * over ambient environment variables for this project's commands. This is
 * deliberate: the project's own .env is the authoritative configuration
 * source for Nova (in production Docker deployments real variables are
 * injected and no .env file is present, so ambient env wins naturally there).
 *
 * Usage: node scripts/run.mjs <command...>
 */
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

try {
  const raw = readFileSync(resolve(root, ".env"), "utf8");
  for (const line of raw.split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq === -1) continue;
    const key = t.slice(0, eq).trim();
    let val = t.slice(eq + 1).trim();
    // Strip inline comments (`KEY=value # note`) without breaking values
    // that legitimately contain '#'.
    if (val.startsWith('"') || val.startsWith("'")) {
      const q = val[0];
      const end = val.indexOf(q, 1);
      if (end !== -1) val = val.slice(1, end);
    } else {
      const hash = val.search(/\s#/u);
      if (hash !== -1) val = val.slice(0, hash).trim();
    }
    if (key) process.env[key] = val;
  }
} catch {
  // no .env file — ambient environment is used as-is
}

const [, , cmd, ...args] = process.argv;
if (!cmd) {
  console.error("Usage: node scripts/run.mjs <command> [args...]");
  process.exit(1);
}
const res = spawnSync(cmd, args, { stdio: "inherit", env: process.env, cwd: root });
process.exit(res.status ?? 1);
