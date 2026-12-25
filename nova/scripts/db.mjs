#!/usr/bin/env node
/**
 * PostgreSQL operations toolkit for Nova Messenger.
 *
 * Commands (also exposed as npm scripts):
 *   up | down             Start/stop the docker-compose `postgres` service
 *   migrate | deploy      Prisma Migrate using DIRECT_URL (preferred) or DATABASE_URL
 *   check                 Connectivity + schema/migration health check (fail fast)
 *   verify                Strict schema, migration, index, extension and count audit
 *   inspect               Row counts, indexes, extensions, migrations and DB size
 *   backup                pg_dump custom-format backup + SHA-256 manifest,
 *                         optional encryption (BACKUP_ENCRYPTION_KEY) and restore
 *                         verification (--verify), plus age-based retention
 *   restore               pg_restore with checksum verification, safety confirmation
 *                         and post-restore schema/count verification
 *
 * Connection strings are read from DATABASE_URL / DIRECT_URL and are never
 * printed. pg tools receive credentials through PG* environment variables, never
 * through command-line arguments or logs.
 */
import { spawnSync } from "node:child_process";
import { createHash, createDecipheriv, createCipheriv, randomBytes, scryptSync } from "node:crypto";
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pipeline } from "node:stream/promises";
import { Prisma, PrismaClient } from "@prisma/client";
import {
  describeDatabaseTarget,
  getMigrationDatabaseUrl,
  getRuntimeDatabaseUrl,
  parsePostgresUrl,
} from "../server/runtime-config.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const isWin = process.platform === "win32";
const BACKUP_MAGIC = Buffer.from("NOVAENC1", "ascii");
const BACKUP_PREFIX = "nova-";
const REQUIRED_INDEXES = [
  "Notification_dataJson_reminder_idx",
  "Message_content_trgm_idx",
  "User_username_trgm_idx",
  "User_displayName_trgm_idx",
  "User_email_trgm_idx",
  "FileAsset_name_trgm_idx",
];
const REQUIRED_EXTENSIONS = ["pg_trgm"];
const MODELS = Prisma.dmmf.datamodel.models;
const MODEL_NAMES = MODELS.map((m) => m.name);
const delegateName = (name) => name[0].toLowerCase() + name.slice(1);

// ---------------------------------------------------------------------------
// Environment + output helpers
// ---------------------------------------------------------------------------

function loadDotEnv() {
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

function sanitize(text) {
  let out = String(text ?? "");
  const secrets = [
    process.env.DATABASE_URL,
    process.env.DIRECT_URL,
    process.env.BACKUP_ENCRYPTION_KEY,
  ].filter((s) => typeof s === "string" && s.length > 0);
  for (const secret of secrets) {
    out = out.split(secret).join("***");
    try {
      const url = new URL(secret);
      if (url.password) {
        out = out.split(decodeURIComponent(url.password)).join("***");
        out = out.split(encodeURIComponent(url.password)).join("***");
        out = out.split(url.password).join("***");
      }
    } catch {
      /* not a URL */
    }
  }
  out = out.replace(/(postgres(?:ql)?:\/\/)[^@\s/]+@/gi, "$1***@");
  return out;
}

function fail(message) {
  throw new Error(message);
}

function log(...args) {
  console.log("[db]", ...args);
}

function sha256File(path) {
  return new Promise((resolveHash, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(path);
    stream.on("error", reject);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolveHash(hash.digest("hex")));
  });
}

function parseFlags(argv, spec) {
  const opts = { ...spec };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      opts.help = true;
      continue;
    }
    if (!arg.startsWith("--")) fail(`Unexpected argument: ${arg}`);
    const eq = arg.indexOf("=");
    const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    if (!(name in opts)) fail(`Unknown option: --${name}`);
    const current = opts[name];
    if (typeof current === "boolean") {
      if (eq !== -1) fail(`Option --${name} does not take a value`);
      opts[name] = true;
    } else {
      const value = eq !== -1 ? arg.slice(eq + 1) : argv[++i];
      if (value === undefined || value.startsWith("--")) fail(`Missing value for --${name}`);
      opts[name] = value;
    }
  }
  return opts;
}

function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MiB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

function timestampSlug(date = new Date()) {
  return date.toISOString().replace(/[:.]/g, "-");
}

function dbNameFromUrl(rawUrl, label = "DATABASE_URL") {
  const url = parsePostgresUrl(rawUrl, label);
  return decodeURIComponent(url.pathname.replace(/^\/+/, ""));
}

function withDatabase(rawUrl, database, label = "DATABASE_URL") {
  const url = parsePostgresUrl(rawUrl, label);
  url.pathname = `/${encodeURIComponent(database)}`;
  return url.toString();
}

// ---------------------------------------------------------------------------
// PostgreSQL binaries
// ---------------------------------------------------------------------------

const pgBinCache = new Map();

function resolvePgBin(name) {
  if (pgBinCache.has(name)) return pgBinCache.get(name);
  const exe = isWin ? `${name}.exe` : name;
  const explicitDir = process.env.PG_BIN;
  if (explicitDir) {
    const candidate = resolve(explicitDir, exe);
    if (!existsSync(candidate)) fail(`PG_BIN does not contain ${exe}: ${explicitDir}`);
    pgBinCache.set(name, candidate);
    return candidate;
  }
  const probe = spawnSync(exe, ["--version"], { encoding: "utf8", windowsHide: true });
  if (!probe.error && probe.status === 0) {
    pgBinCache.set(name, exe);
    return exe;
  }
  fail(
    `PostgreSQL tool "${name}" was not found on PATH. Install PostgreSQL client tools (pg_dump, pg_restore, psql) or set PG_BIN to their directory.`
  );
}

function pgEnv(rawUrl, overrideDatabase, label = "DATABASE_URL") {
  const url = parsePostgresUrl(rawUrl, label);
  const env = { ...process.env };
  const host = url.hostname.replace(/^\[|\]$/g, "");
  env.PGHOST = host;
  env.PGPORT = url.port || "5432";
  const user = decodeURIComponent(url.username);
  if (user) env.PGUSER = user;
  else delete env.PGUSER;
  const password = decodeURIComponent(url.password);
  if (url.password) env.PGPASSWORD = password;
  else delete env.PGPASSWORD;
  env.PGDATABASE = overrideDatabase ?? decodeURIComponent(url.pathname.replace(/^\/+/, ""));
  const sslmode = url.searchParams.get("sslmode");
  if (sslmode) env.PGSSLMODE = sslmode;
  else delete env.PGSSLMODE;
  env.PGCONNECT_TIMEOUT = env.PGCONNECT_TIMEOUT || "15";
  return env;
}

function runPg(name, args, rawUrl, { overrideDatabase, label = "DATABASE_URL", allowFailure = false } = {}) {
  if (!rawUrl) fail(`${label} is required for PostgreSQL operations`);
  const env = pgEnv(rawUrl, overrideDatabase, label);
  const bin = resolvePgBin(name);
  const res = spawnSync(bin, args, {
    env,
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
    windowsHide: true,
  });
  if (res.error) {
    throw new Error(`Failed to run ${name}: ${sanitize(res.error.message)}`);
  }
  if (res.status !== 0 && !allowFailure) {
    const detail = sanitize((res.stderr || res.stdout || "").trim());
    throw new Error(`${name} failed (exit ${res.status})${detail ? `: ${detail}` : ""}`);
  }
  return { status: res.status, stdout: res.stdout ?? "", stderr: sanitize(res.stderr ?? "") };
}

function psql(rawUrl, sql, { database = "postgres", args = [] } = {}) {
  const res = runPg(
    "psql",
    ["-X", "-v", "ON_ERROR_STOP=1", "-q", "-t", "-A", "-d", database, ...args, "-c", sql],
    rawUrl,
    { overrideDatabase: database }
  );
  return res.stdout.trim();
}

function ensureDatabaseExists(baseUrl, database) {
  if (!/^[a-z0-9_]+$/.test(database)) fail(`Unsafe database name: ${database}`);
  const exists = psql(baseUrl, `SELECT 1 FROM pg_database WHERE datname = '${database}'`);
  if (exists === "1") return false;
  psql(baseUrl, `CREATE DATABASE "${database}"`);
  return true;
}

function dropDatabase(baseUrl, database) {
  if (!/^[a-z0-9_]+$/.test(database)) fail(`Unsafe database name: ${database}`);
  try {
    psql(baseUrl, `DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
  } catch (err) {
    console.warn(`[db] warning: failed to drop temporary database ${database}: ${sanitize(err.message)}`);
  }
}

// ---------------------------------------------------------------------------
// Prisma connection + verification
// ---------------------------------------------------------------------------

function connectPrisma(rawUrl, label = "DATABASE_URL") {
  const validated = getRuntimeDatabaseUrl(parsePostgresUrl(rawUrl, label).toString());
  return new PrismaClient({ datasourceUrl: validated, errorFormat: "minimal" });
}

async function pingPrisma(prisma, rawUrl) {
  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch (err) {
    throw new Error(
      `PostgreSQL is unavailable at ${describeDatabaseTarget(parsePostgresUrl(rawUrl).toString())}: ${sanitize(err.message)}`
    );
  }
}

async function tableCounts(prisma) {
  const counts = {};
  for (const model of MODELS) {
    counts[model.name] = await prisma[delegateName(model.name)].count();
  }
  return counts;
}

function localMigrationNames() {
  const dir = resolve(root, "prisma/migrations");
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(dir, entry.name, "migration.sql")))
    .map((entry) => entry.name)
    .sort();
}

const EXPECTED_DATA_TYPES = {
  String: ["text", "character varying"],
  Int: ["integer"],
  BigInt: ["bigint"],
  Float: ["double precision"],
  Decimal: ["numeric"],
  Boolean: ["boolean"],
  DateTime: ["timestamp without time zone"],
  Json: ["jsonb"],
  Bytes: ["bytea"],
};

async function verifyDatabase(prisma, { includeCounts = true, expectedCounts = null } = {}) {
  const problems = [];

  const tables = (
    await prisma.$queryRaw`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
    `
  ).map((r) => String(r.table_name));
  const tableSet = new Set(tables);
  const expectedTables = [...MODEL_NAMES, "_prisma_migrations"];
  for (const t of expectedTables) {
    if (!tableSet.has(t)) problems.push(`missing table: ${t}`);
  }
  for (const t of tables) {
    if (!expectedTables.includes(t)) problems.push(`unexpected table in public schema: ${t}`);
  }

  const columnRows = await prisma.$queryRaw`
    SELECT table_name, column_name, data_type, udt_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
  `;
  const columnsByTable = new Map();
  for (const r of columnRows) {
    const table = String(r.table_name);
    if (!columnsByTable.has(table)) columnsByTable.set(table, new Map());
    columnsByTable.get(table).set(String(r.column_name), {
      dataType: String(r.data_type),
      udt: String(r.udt_name),
    });
  }

  for (const model of MODELS) {
    if (!tableSet.has(model.name)) continue;
    const cols = columnsByTable.get(model.name) ?? new Map();
    for (const field of model.fields) {
      if (field.kind !== "scalar" && field.kind !== "enum") continue;
      const actual = cols.get(field.name);
      if (!actual) {
        problems.push(`${model.name}: missing column ${field.name}`);
        continue;
      }
      const allowed = EXPECTED_DATA_TYPES[field.type];
      if (allowed && !allowed.includes(actual.dataType)) {
        problems.push(
          `${model.name}.${field.name}: expected ${field.type} (${allowed.join("/")}) but found ${actual.dataType}`
        );
      }
      if (field.type === "Json" && actual.udt !== "jsonb") {
        problems.push(`${model.name}.${field.name}: JSON column must be jsonb (found ${actual.udt})`);
      }
    }
  }

  // Applied migrations + no failed/unfinished entries.
  let appliedMigrations = [];
  if (tableSet.has("_prisma_migrations")) {
    const migrations = await prisma.$queryRaw`
      SELECT migration_name, finished_at, rolled_back_at, applied_steps_count
      FROM _prisma_migrations ORDER BY started_at ASC
    `;
    const failed = migrations.filter((m) => !m.finished_at || m.rolled_back_at);
    for (const m of failed) {
      problems.push(`unfinished or rolled-back migration recorded: ${m.migration_name}`);
    }
    appliedMigrations = migrations
      .filter((m) => m.finished_at && !m.rolled_back_at)
      .map((m) => String(m.migration_name));
    const local = localMigrationNames();
    for (const name of local) {
      if (!appliedMigrations.includes(name)) problems.push(`local migration not applied: ${name}`);
    }
    for (const name of appliedMigrations) {
      if (!local.includes(name)) problems.push(`applied migration missing from prisma/migrations: ${name}`);
    }
    if (appliedMigrations.length === 0) problems.push("no applied Prisma migrations recorded");
  }

  // Extensions.
  const extensions = (
    await prisma.$queryRaw`SELECT extname FROM pg_extension ORDER BY extname`
  ).map((r) => String(r.extname));
  for (const ext of REQUIRED_EXTENSIONS) {
    if (!extensions.includes(ext)) problems.push(`required PostgreSQL extension missing: ${ext}`);
  }

  // Indexes + validity.
  const indexRows = await prisma.$queryRaw`
    SELECT c.relname AS indexname, i.indisvalid AS is_valid, i.indisready AS is_ready
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
    JOIN pg_class t ON t.oid = i.indrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
  `;
  const indexMap = new Map(indexRows.map((r) => [String(r.indexname), r]));
  for (const name of REQUIRED_INDEXES) {
    const row = indexMap.get(name);
    if (!row) problems.push(`required query index missing: ${name}`);
    else if (!row.is_valid || !row.is_ready) problems.push(`index is not valid/ready: ${name}`);
  }

  const fkCountRows = await prisma.$queryRaw`
    SELECT count(*)::int AS count
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE c.contype = 'f' AND n.nspname = 'public'
  `;
  const foreignKeys = Number(fkCountRows[0]?.count ?? 0);

  const versionRows = await prisma.$queryRaw`SELECT version() AS version, current_database() AS database`;
  const version = String(versionRows[0]?.version ?? "unknown");
  const database = String(versionRows[0]?.database ?? "unknown");

  let counts = null;
  if (includeCounts) {
    counts = {};
    for (const model of MODELS) {
      if (!tableSet.has(model.name)) {
        counts[model.name] = 0;
        continue;
      }
      counts[model.name] = await prisma[delegateName(model.name)].count();
    }
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    if (expectedCounts) {
      for (const model of MODELS) {
        const expected = expectedCounts[model.name];
        if (expected === undefined) continue;
        if (counts[model.name] !== expected) {
          problems.push(
            `${model.name}: row count mismatch (expected ${expected}, found ${counts[model.name]})`
          );
        }
      }
    }
    return {
      ok: problems.length === 0,
      problems,
      version,
      database,
      counts,
      totals: {
        tables: tableSet.size,
        rows: total,
        appliedMigrations: appliedMigrations.length,
        indexes: indexRows.length,
        foreignKeys,
      },
      appliedMigrations,
      extensions,
      indexes: indexRows.map((r) => String(r.indexname)).sort(),
    };
  }

  return {
    ok: problems.length === 0,
    problems,
    version,
    database,
    counts: null,
    totals: {
      tables: tableSet.size,
      rows: null,
      appliedMigrations: appliedMigrations.length,
      indexes: indexRows.length,
      foreignKeys,
    },
    appliedMigrations,
    extensions,
    indexes: indexRows.map((r) => String(r.indexname)).sort(),
  };
}

// ---------------------------------------------------------------------------
// Commands: up / down / migrate / deploy / check / verify / inspect
// ---------------------------------------------------------------------------

function runDockerCompose(args) {
  const probe = spawnSync("docker", ["compose", "version"], { encoding: "utf8", windowsHide: true });
  if (probe.error || probe.status !== 0) {
    fail(
      "Docker Compose is not available in this environment. Install/start Docker Desktop or point DATABASE_URL at an existing PostgreSQL server."
    );
  }
  const res = spawnSync("docker", ["compose", ...args], {
    cwd: root,
    stdio: "inherit",
    shell: isWin,
  });
  if (res.status !== 0) fail(`docker compose ${args.join(" ")} failed (exit ${res.status})`);
}

function cmdUp() {
  runDockerCompose(["up", "-d", "--wait", "postgres"]);
  log("PostgreSQL service is up (docker compose service: postgres)");
}

function cmdDown() {
  runDockerCompose(["stop", "postgres"]);
  log("PostgreSQL service stopped (data volume preserved)");
}

function cmdMigrate(subcommand, argv) {
  const migrationUrl = getMigrationDatabaseUrl(process.env);
  const target = describeDatabaseTarget(migrationUrl);
  log(`prisma migrate ${subcommand} -> ${target}${process.env.DIRECT_URL?.trim() ? " (via DIRECT_URL)" : ""}`);
  const res = spawnSync("npx", ["prisma", "migrate", subcommand, ...argv], {
    cwd: root,
    env: { ...process.env, DATABASE_URL: migrationUrl, DIRECT_URL: migrationUrl },
    stdio: "inherit",
    shell: isWin,
  });
  if (res.error) fail(`Failed to run prisma migrate: ${res.error.message}`);
  process.exit(res.status ?? 1);
}

async function cmdCheck() {
  parsePostgresUrl(process.env.DATABASE_URL, "DATABASE_URL");
  if (process.env.DIRECT_URL && process.env.DIRECT_URL.trim()) {
    parsePostgresUrl(process.env.DIRECT_URL, "DIRECT_URL");
  }
  const runtimeUrl = parsePostgresUrl(process.env.DATABASE_URL, "DATABASE_URL").toString();
  const prisma = connectPrisma(runtimeUrl);
  try {
    try {
      await pingPrisma(prisma, runtimeUrl);
    } catch (err) {
      fail(
        `${err.message}\n  Hint: start PostgreSQL with "npm run db:up" (Docker) or fix DATABASE_URL, then run "npm run db:deploy".`
      );
    }
    const result = await verifyDatabase(prisma, { includeCounts: false });
    log(`connected: ${describeDatabaseTarget(runtimeUrl)}`);
    log(`server: ${result.version.split(",")[0]}`);
    log(`migrations applied: ${result.appliedMigrations.join(", ") || "none"}`);
    if (!result.ok) {
      fail(
        `database schema check failed:\n  - ${result.problems.join("\n  - ")}\n  Hint: run "npm run db:deploy" against a migrated schema.`
      );
    }
    log("database check passed (connectivity, tables, columns, migrations, indexes, extensions)");
  } finally {
    await prisma.$disconnect().catch(() => {});
  }
}

async function cmdVerify() {
  const runtimeUrl = parsePostgresUrl(process.env.DATABASE_URL, "DATABASE_URL").toString();
  const prisma = connectPrisma(runtimeUrl);
  try {
    await pingPrisma(prisma, runtimeUrl);
    const result = await verifyDatabase(prisma, { includeCounts: true });
    log(`target: ${describeDatabaseTarget(runtimeUrl)}`);
    log(
      `verified: tables=${result.totals.tables} rows=${result.totals.rows} migrations=${result.totals.appliedMigrations} indexes=${result.totals.indexes} foreignKeys=${result.totals.foreignKeys}`
    );
    log(`extensions: ${result.extensions.join(", ")}`);
    if (!result.ok) {
      fail(`verification failed with ${result.problems.length} problem(s):\n  - ${result.problems.join("\n  - ")}`);
    }
    log("verification passed");
  } finally {
    await prisma.$disconnect().catch(() => {});
  }
}

async function cmdInspect(argv) {
  const opts = parseFlags(argv, { json: false });
  const runtimeUrl = parsePostgresUrl(process.env.DATABASE_URL, "DATABASE_URL").toString();
  const prisma = connectPrisma(runtimeUrl);
  try {
    await pingPrisma(prisma, runtimeUrl);
    const result = await verifyDatabase(prisma, { includeCounts: true });
    const sizeRows = await prisma.$queryRaw`SELECT pg_size_pretty(pg_database_size(current_database())) AS size`;
    const maxIdRows = await prisma.$queryRaw`
      SELECT relname AS table_name, reltuples::bigint AS estimated_rows
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r'
      ORDER BY relname
    `;
    const summary = {
      target: describeDatabaseTarget(runtimeUrl),
      version: result.version,
      databaseSize: String(sizeRows[0]?.size ?? "unknown"),
      schema: {
        ok: result.ok,
        problems: result.problems,
        tables: result.totals.tables,
        indexes: result.indexes,
        foreignKeys: result.totals.foreignKeys,
        extensions: result.extensions,
        appliedMigrations: result.appliedMigrations,
      },
      counts: result.counts,
      totals: { tables: result.totals.tables, rows: result.totals.rows },
      estimates: Object.fromEntries(maxIdRows.map((r) => [String(r.table_name), Number(r.estimated_rows)])),
    };
    if (opts.json) {
      console.log(JSON.stringify(summary, null, 2));
      if (!result.ok) process.exitCode = 1;
      return;
    }
    log(`target: ${summary.target}`);
    log(`database size: ${summary.databaseSize}; ${result.version.split(",")[0]}`);
    log(`schema: ${result.ok ? "ok" : `problems (${result.problems.length})`}`);
    log(`migrations: ${result.appliedMigrations.join(", ") || "none"}`);
    log(`extensions: ${result.extensions.join(", ")}`);
    const nonEmpty = Object.entries(result.counts ?? {}).filter(([, n]) => n > 0);
    console.log("rows per non-empty table:");
    for (const [name, count] of nonEmpty) console.log(`  ${name.padEnd(22)} ${String(count).padStart(8)}`);
    log(`total rows: ${result.totals.rows} across ${result.totals.tables} tables, ${result.totals.indexes} indexes, ${result.totals.foreignKeys} foreign keys`);
    if (!result.ok) {
      console.error(result.problems.map((p) => `  - ${p}`).join("\n"));
      process.exitCode = 1;
    }
  } finally {
    await prisma.$disconnect().catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Backup encryption (AES-256-GCM, streaming)
// ---------------------------------------------------------------------------

function encryptionKey(passphrase, salt) {
  return scryptSync(passphrase, salt, 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
}

async function encryptFile(source, destination, passphrase) {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = encryptionKey(passphrase, salt);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const tmpCiphertext = `${destination}.tmp-${process.pid}`;
  await pipeline(createReadStream(source), cipher, createWriteStream(tmpCiphertext));
  const tag = cipher.getAuthTag();
  const out = createWriteStream(destination);
  out.write(Buffer.concat([BACKUP_MAGIC, salt, iv]));
  await new Promise((resolveWrite, rejectWrite) => {
    const src = createReadStream(tmpCiphertext);
    src.on("error", rejectWrite);
    out.on("error", rejectWrite);
    out.on("finish", resolveWrite);
    src.on("end", () => {
      out.end(tag);
    });
    src.pipe(out, { end: false });
  });
  rmSync(tmpCiphertext, { force: true });
}

async function decryptFile(source, destination, passphrase) {
  const handle = await open(source, "r");
  try {
    const stat = await handle.stat();
    if (stat.size < BACKUP_MAGIC.length + 16 + 12 + 16) fail("Encrypted backup file is truncated");
    const header = Buffer.alloc(BACKUP_MAGIC.length + 16 + 12);
    await handle.read(header, 0, header.length, 0);
    if (!header.subarray(0, BACKUP_MAGIC.length).equals(BACKUP_MAGIC)) {
      fail("Backup file does not start with the Nova encryption header");
    }
    let offset = BACKUP_MAGIC.length;
    const salt = header.subarray(offset, offset + 16);
    offset += 16;
    const iv = header.subarray(offset, offset + 12);
    const tag = Buffer.alloc(16);
    await handle.read(tag, 0, 16, stat.size - 16);
    const start = header.length;
    const end = stat.size - 17;
    if (end < start) fail("Encrypted backup file contains no ciphertext");
    const key = encryptionKey(passphrase, salt);
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    await pipeline(createReadStream(source, { start, end }), decipher, createWriteStream(destination));
  } catch (err) {
    rmSync(destination, { force: true });
    if (/Unsupported state|auth/i.test(String(err?.message))) {
      fail("Failed to decrypt backup: wrong BACKUP_ENCRYPTION_KEY or corrupted file");
    }
    throw err;
  } finally {
    await handle.close();
  }
}

async function materializeBackup(file, manifest) {
  if (!existsSync(file)) fail(`Backup file not found: ${file}`);
  const isEncrypted = file.endsWith(".enc") || manifest?.encrypted === true;
  if (!isEncrypted) return { path: file, tempPath: null };

  if (manifest?.encryption !== "aes-256-gcm") {
    fail("Encrypted backup is missing a valid manifest declaring aes-256-gcm encryption");
  }
  const passphrase = process.env.BACKUP_ENCRYPTION_KEY;
  if (!passphrase) fail("Backup is encrypted; set BACKUP_ENCRYPTION_KEY to restore or verify it");
  const tmp = join(tmpdir(), `nova-restore-${process.pid}-${randomBytes(6).toString("hex")}.dump`);
  await decryptFile(file, tmp, passphrase);
  if (manifest.payloadSha256) {
    const plainHash = await sha256File(tmp);
    if (plainHash !== manifest.payloadSha256) {
      rmSync(tmp, { force: true });
      fail("Decrypted backup payload checksum does not match manifest payloadSha256");
    }
  }
  return { path: tmp, tempPath: tmp };
}

// ---------------------------------------------------------------------------
// Backup / restore
// ---------------------------------------------------------------------------

function loadManifest(file) {
  const manifestPath = `${file}.manifest.json`;
  if (!existsSync(manifestPath)) return { manifestPath, manifest: null };
  try {
    return { manifestPath, manifest: JSON.parse(readFileSync(manifestPath, "utf8")) };
  } catch {
    fail(`Backup manifest is not valid JSON: ${manifestPath}`);
  }
}

function pruneBackups(outDir, { retentionDays, keepLast }) {
  if (!existsSync(outDir)) return [];
  const files = readdirSync(outDir)
    .filter((f) => f.startsWith(BACKUP_PREFIX) && (f.endsWith(".dump") || f.endsWith(".dump.enc")))
    .map((f) => ({ name: f, path: join(outDir, f), mtimeMs: statSync(join(outDir, f)).mtimeMs }))
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
  const now = Date.now();
  const removed = [];
  files.forEach((entry, index) => {
    const ageDays = (now - entry.mtimeMs) / (1000 * 60 * 60 * 24);
    if (index < keepLast) return;
    if (ageDays <= retentionDays) return;
    rmSync(entry.path, { force: true });
    rmSync(`${entry.path}.manifest.json`, { force: true });
    removed.push(entry.name);
  });
  return removed;
}

async function restoreIntoFreshDatabase({
  baseUrl,
  database,
  dumpPath,
  expectedCounts,
}) {
  ensureDatabaseExists(baseUrl, database);
  try {
    runPg(
      "pg_restore",
      ["--no-owner", "--no-privileges", "--exit-on-error", "-d", database, dumpPath],
      baseUrl,
      { overrideDatabase: database }
    );
    const verifyUrl = withDatabase(baseUrl, database);
    const prisma = connectPrisma(verifyUrl);
    try {
      await pingPrisma(prisma, verifyUrl);
      const result = await verifyDatabase(prisma, { includeCounts: true, expectedCounts });
      if (!result.ok) {
        fail(`restored database verification failed:\n  - ${result.problems.join("\n  - ")}`);
      }
      return { counts: result.counts, totals: result.totals };
    } finally {
      await prisma.$disconnect().catch(() => {});
    }
  } finally {
    dropDatabase(baseUrl, database);
  }
}

async function cmdBackup(argv) {
  const opts = parseFlags(argv, {
    help: false,
    "out-dir": resolve(root, "backups"),
    "retention-days": String(process.env.BACKUP_RETENTION_DAYS || "14"),
    "keep-last": "1",
    label: "manual",
    verify: false,
    "no-prune": false,
  });
  if (opts.help) {
    console.log(
      "Usage: db backup [--out-dir <dir>] [--retention-days <n>] [--keep-last <n>] [--label <safe>] [--verify] [--no-prune]"
    );
    return;
  }
  const retentionDays = Number(opts["retention-days"]);
  const keepLast = Number(opts["keep-last"]);
  if (!Number.isFinite(retentionDays) || retentionDays < 0) fail("--retention-days must be >= 0");
  if (!Number.isInteger(keepLast) || keepLast < 1) fail("--keep-last must be an integer >= 1");
  if (!/^[A-Za-z0-9_-]+$/.test(opts.label)) fail("--label may contain only letters, digits, _ and -");

  const sourceUrl = getMigrationDatabaseUrl(process.env);
  const target = describeDatabaseTarget(sourceUrl);
  const source = connectPrisma(sourceUrl);
  let counts;
  try {
    await pingPrisma(source, sourceUrl);
    counts = await tableCounts(source);
  } finally {
    await source.$disconnect().catch(() => {});
  }

  const outDir = resolve(opts["out-dir"]);
  mkdirSync(outDir, { recursive: true });
  const createdAt = new Date();
  const baseName = `${BACKUP_PREFIX}${dbNameFromUrl(sourceUrl).replace(/[^A-Za-z0-9_-]/g, "_")}-${timestampSlug(createdAt)}-${opts.label}.dump`;
  const dumpPath = join(outDir, baseName);
  const tmpDump = join(outDir, `.${baseName}.tmp-${process.pid}`);
  try {
    runPg(
      "pg_dump",
      ["--format=custom", "--compress=6", "--no-owner", "--no-privileges", "--file", tmpDump],
      sourceUrl
    );
    runPg("pg_restore", ["--list", tmpDump], sourceUrl, { allowFailure: false });
    const payloadSha256 = await sha256File(tmpDump);
    const payloadBytes = statSync(tmpDump).size;

    let artifactPath = dumpPath;
    let encrypted = false;
    let sha256;
    let bytes;
    const passphrase = process.env.BACKUP_ENCRYPTION_KEY;
    if (passphrase && passphrase.trim().length > 0) {
      if (passphrase.length < 16) fail("BACKUP_ENCRYPTION_KEY must be at least 16 characters");
      artifactPath = `${dumpPath}.enc`;
      await encryptFile(tmpDump, artifactPath, passphrase);
      rmSync(tmpDump, { force: true });
      encrypted = true;
      sha256 = await sha256File(artifactPath);
      bytes = statSync(artifactPath).size;
    } else {
      renameSync(tmpDump, artifactPath);
      sha256 = payloadSha256;
      bytes = payloadBytes;
    }

    const manifest = {
      manifestVersion: 1,
      createdAt: createdAt.toISOString(),
      tool: "scripts/db.mjs",
      target: { host: target.split("/")[0], database: target.split("/").slice(1).join("/") },
      file: artifactPath.split(/[\\/]/).pop(),
      format: "pg_dump custom",
      encrypted,
      encryption: encrypted ? "aes-256-gcm" : null,
      bytes,
      sha256,
      payloadBytes: encrypted ? payloadBytes : null,
      payloadSha256: payloadSha256,
      tableCounts: counts,
      totalRows: Object.values(counts).reduce((a, b) => a + b, 0),
      restoreVerified: false,
      restoreVerifiedAt: null,
      restoreVerification: null,
    };
    const manifestPath = `${artifactPath}.manifest.json`;
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

    log(
      `backup written: ${artifactPath} (${formatBytes(bytes)}, sha256=${sha256}, ${manifest.totalRows} rows in ${MODEL_NAMES.length} tables)`
    );
    if (encrypted) log("backup encrypted with AES-256-GCM (BACKUP_ENCRYPTION_KEY)");

    if (opts.verify) {
      const verifyDb = `nova_verify_${Date.now()}_${randomBytes(3).toString("hex")}`;
      const materialized = await materializeBackup(artifactPath, manifest);
      try {
        log("verifying backup by restoring into an isolated temporary database...");
        const restored = await restoreIntoFreshDatabase({
          baseUrl: sourceUrl,
          database: verifyDb,
          dumpPath: materialized.path,
          expectedCounts: counts,
        });
        manifest.restoreVerified = true;
        manifest.restoreVerifiedAt = new Date().toISOString();
        manifest.restoreVerification = {
          method: "pg_restore into fresh temporary database + full row-count and schema verification",
          tables: restored.totals.tables,
          rows: restored.totals.rows,
          countsMatched: true,
        };
        writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
        log(`restore verification passed: ${restored.totals.rows} rows in ${restored.totals.tables} tables matched`);
      } finally {
        if (materialized.tempPath) rmSync(materialized.tempPath, { force: true });
      }
    } else {
      log("restore verification skipped (pass --verify to restore-test into a temporary database before counting this backup)");
    }

    if (!opts["no-prune"]) {
      const removed = pruneBackups(outDir, { retentionDays, keepLast });
      if (removed.length > 0) log(`pruned ${removed.length} expired backup(s): ${removed.join(", ")}`);
    }
    log(
      `manifest: ${manifestPath} (restoreVerified=${manifest.restoreVerified}, retentionDays=${retentionDays}, keepLast=${keepLast})`
    );
  } finally {
    rmSync(tmpDump, { force: true });
  }
}

async function cmdRestore(argv) {
  const opts = parseFlags(argv, {
    help: false,
    file: null,
    "target-url": null,
    "into-db": null,
    yes: false,
    sha256: null,
    "skip-verify": false,
    "no-clean": false,
  });
  if (opts.help) {
    console.log(
      "Usage: db restore --file <backup.dump[.enc]> (--target-url <url> | --into-db <name>) --yes [--sha256 <hex>] [--skip-verify] [--no-clean]"
    );
    return;
  }
  if (!opts.file) fail("--file <backup> is required");
  if (!opts.yes) {
    fail(
      "Refusing to restore without --yes: restore replaces objects in the target database. Use --target-url <url> or --into-db <name> explicitly."
    );
  }
  const backupFile = resolve(opts.file);
  if (!existsSync(backupFile)) fail(`Backup file not found: ${backupFile}`);
  const { manifest } = loadManifest(backupFile);
  if (!manifest && !opts.sha256) {
    fail("No manifest found next to the backup; pass --sha256 <hex> to verify the backup checksum explicitly");
  }

  // Identify target before doing any destructive work.
  let targetUrl;
  if (opts["target-url"] && opts["into-db"]) fail("Use either --target-url or --into-db, not both");
  if (opts["target-url"]) {
    targetUrl = parsePostgresUrl(opts["target-url"], "--target-url").toString();
  } else if (opts["into-db"]) {
    const base = parsePostgresUrl(process.env.DATABASE_URL, "DATABASE_URL");
    if (!/^[A-Za-z0-9_]+$/.test(opts["into-db"])) fail("--into-db must be a plain database name");
    base.pathname = `/${encodeURIComponent(opts["into-db"])}`;
    targetUrl = base.toString();
  } else {
    fail("Provide --target-url <url> or --into-db <name> explicitly");
  }
  const targetDb = dbNameFromUrl(targetUrl, "--target-url");

  const expectedArtifactSha = opts.sha256 ? opts.sha256.trim().toLowerCase() : manifest.sha256;
  const actualArtifactSha = await sha256File(backupFile);
  if (actualArtifactSha !== expectedArtifactSha) {
    fail(
      `Backup checksum mismatch: expected ${expectedArtifactSha}, actual ${actualArtifactSha}; refusing to restore`
    );
  }
  log(`checksum verified: ${backupFile} sha256=${actualArtifactSha}`);
  if (manifest?.createdAt) log(`backup createdAt: ${manifest.createdAt}`);

  // Ensure target database exists (fresh recovery target).
  const baseForCreate = withDatabase(targetUrl, "postgres");
  try {
    ensureDatabaseExists(baseForCreate, targetDb);
  } catch (err) {
    fail(
      `Cannot create target database "${targetDb}" (it may already exist or the role lacks CREATEDB). Create it first or use --into-db on an existing server. Detail: ${sanitize(err.message)}`
    );
  }

  const materialized = await materializeBackup(backupFile, manifest);
  try {
    const args = ["--no-owner", "--no-privileges", "--exit-on-error"];
    if (!opts["no-clean"]) args.push("--clean", "--if-exists");
    args.push("-d", targetDb, materialized.path);
    log(`restoring into ${describeDatabaseTarget(targetUrl)} ...`);
    runPg("pg_restore", args, targetUrl, { overrideDatabase: targetDb });
    log("pg_restore completed");

    if (!opts["skip-verify"]) {
      const prisma = connectPrisma(targetUrl);
      try {
        await pingPrisma(prisma, targetUrl);
        const result = await verifyDatabase(prisma, {
          includeCounts: true,
          expectedCounts: manifest?.tableCounts ?? null,
        });
        if (!result.ok) {
          fail(`restored database verification failed:\n  - ${result.problems.join("\n  - ")}`);
        }
        if (manifest?.tableCounts) {
          log(`restored row counts match manifest: ${result.totals.rows} rows across ${MODEL_NAMES.length} tables`);
        } else {
          log(`restored database verified: ${result.totals.rows} rows across ${result.totals.tables} tables`);
        }
      } finally {
        await prisma.$disconnect().catch(() => {});
      }
    } else {
      log("post-restore verification skipped (--skip-verify)");
    }
    log(`restore complete: ${describeDatabaseTarget(targetUrl)}`);
  } finally {
    if (materialized.tempPath) rmSync(materialized.tempPath, { force: true });
  }
}

// ---------------------------------------------------------------------------
// Entry
// ---------------------------------------------------------------------------

function usage() {
  console.log(
    `Usage: node scripts/db.mjs <command> [options]

Commands:
  up | down                        Start/stop the docker-compose PostgreSQL service
  migrate [args...]                prisma migrate dev (DIRECT_URL preferred)
  deploy [args...]                 prisma migrate deploy (DIRECT_URL preferred)
  check                            Connectivity + schema/migration check
  verify                           Strict schema/migration/index/count verification
  inspect [--json]                 Row counts, indexes, extensions, size
  backup [options]                 pg_dump backup + manifest (+ optional encrypt/verify)
  restore --file <f> --yes ...     pg_restore with checksum + post-restore verification`
  );
}

async function main() {
  loadDotEnv();
  const [command, ...argv] = process.argv.slice(2);
  switch (command) {
    case "up":
      return cmdUp();
    case "down":
      return cmdDown();
    case "migrate":
      return cmdMigrate("dev", argv);
    case "deploy":
      return cmdMigrate("deploy", argv);
    case "check":
      return cmdCheck();
    case "verify":
      return cmdVerify();
    case "inspect":
      return cmdInspect(argv);
    case "backup":
      return cmdBackup(argv);
    case "restore":
      return cmdRestore(argv);
    case undefined:
    case "help":
    case "--help":
      usage();
      return;
    default:
      fail(`Unknown command: ${command}`);
  }
}

main().catch((err) => {
  console.error(`[db] FAILED: ${sanitize(err instanceof Error ? err.message : String(err))}`);
  process.exit(1);
});
