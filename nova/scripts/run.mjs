/**
 * Project-local command wrapper / env loader.
 *
 * Loads `.env` from the project root WITHOUT overriding variables already set
 * in the ambient environment. This is the standard dotenv precedence: production
 * orchestration (Docker/Kubernetes/CI) injects real variables and they win over
 * any stale local `.env`; local development simply relies on `.env`.
 *
 * Leading `KEY=VALUE` arguments set env vars for the command in a
 * cross-platform way (used by `npm start` to set NODE_ENV=production).
 *
 * Usage: node scripts/run.mjs [KEY=VALUE ...] <command...>
 */
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

try {
  const raw = readFileSync(resolve(root, ".env"), "utf8");
  for (const line of raw.split(/\r?\n/)) {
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
    if (key && process.env[key] === undefined) process.env[key] = val;
  }
} catch {
  // no .env file — ambient environment is used as-is
}

const argv = process.argv.slice(2);
while (argv.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(argv[0])) {
  const raw = argv.shift();
  const eq = raw.indexOf("=");
  process.env[raw.slice(0, eq)] = raw.slice(eq + 1);
}

const [cmd, ...args] = argv;
if (!cmd) {
  console.error("Usage: node scripts/run.mjs [KEY=VALUE ...] <command> [args...]");
  process.exit(1);
}

// On Windows npm/npx are .cmd shims and cannot be spawned without a shell.
const isWin = process.platform === "win32";
const res = spawnSync(cmd, args, {
  stdio: "inherit",
  env: process.env,
  cwd: root,
  shell: isWin,
});
if (res.error) {
  console.error(res.error.message);
  process.exit(1);
}
process.exit(res.status ?? 1);
