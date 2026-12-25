#!/usr/bin/env node
/**
 * One-time, idempotent migration from the legacy SQLite database to PostgreSQL.
 *
 * Safety requirements enforced by this script:
 *  - A verified copy of the source SQLite file must be supplied via --backup
 *    and its SHA-256 must match the file being migrated (and --expect-sha256
 *    when provided). Nothing is written before these checks pass.
 *  - Source integrity is validated (PRAGMA integrity_check / foreign_key_check)
 *    and every row/column is validated against the Prisma DMMF types before
 *    any write: malformed JSON, wrong types or NULL in a required column abort
 *    the migration.
 *  - Rows are written in foreign-key dependency order in idempotent batches of
 *    primary-key upserts inside transactions, with bounded retries for
 *    transient PostgreSQL/connection errors. Safe to re-run after a failure.
 *  - Verification compares every row/column (counts, primary keys, unique
 *    constraints, foreign keys, JSON structure, timestamps, booleans) between
 *    SQLite and PostgreSQL. A report JSON is written with the measured state.
 *
 * PostgreSQL is the only supported runtime database; this script only reads
 * the legacy SQLite file for the one-time migration.
 *
 * Usage:
 *   node scripts/migrate-sqlite-to-postgres.mjs \
 *     --backup <verified-copy.db> [--sqlite ../db/custom.db] [--dry-run]
 *     [--verify-only] [--batch-size 100] [--report <path>]
 *     [--expect-sha256 <hex>]
 *
 * Connection strings are read from DIRECT_URL (preferred for direct writes) or
 * DATABASE_URL and are NEVER logged.
 */
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { Prisma, PrismaClient } from "@prisma/client";
import { describeDatabaseTarget, parsePostgresUrl } from "../server/runtime-config.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// Load .env without overriding ambient variables (same precedence as run.mjs).
try {
  const raw = readFileSync(resolve(root, ".env"), "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq === -1) continue;
    const key = t.slice(0, eq).trim();
    let val = t.slice(eq + 1).trim();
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
  // Ambient environment only.
}

// ---------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const opts = {
    sqlite: resolve(root, "../db/custom.db"),
    backup: null,
    expectSha256: null,
    batchSize: 100,
    dryRun: false,
    verifyOnly: false,
    report: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`Missing value for ${arg}`);
      return v;
    };
    switch (arg) {
      case "--sqlite": opts.sqlite = resolve(next()); break;
      case "--backup": opts.backup = resolve(next()); break;
      case "--expect-sha256": opts.expectSha256 = next().trim().toLowerCase(); break;
      case "--batch-size": {
        const n = Number(next());
        if (!Number.isInteger(n) || n < 1 || n > 2000) throw new Error("--batch-size must be an integer between 1 and 2000");
        opts.batchSize = n;
        break;
      }
      case "--report": opts.report = resolve(next()); break;
      case "--dry-run": opts.dryRun = true; break;
      case "--verify-only": opts.verifyOnly = true; break;
      case "--help":
      case "-h":
        console.log("Usage: node scripts/migrate-sqlite-to-postgres.mjs --backup <verified-copy.db> [--sqlite <path>] [--expect-sha256 <hex>] [--dry-run] [--verify-only] [--batch-size N] [--report <path>]");
        process.exit(0);
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

const sha256File = (path) =>
  new Promise((resolveHash, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(path);
    stream.on("error", reject);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolveHash(hash.digest("hex")));
  });

const log = (...args) => console.log("[migrate]", ...args);
const sanitizeError = (err) => {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.replace(/(postgres(?:ql)?:\/\/)[^@\s]+@/gi, "$1***@");
};

// ---------------------------------------------------------------------------
// Model ordering and contracts
// ---------------------------------------------------------------------------

/**
 * FK dependency order: referenced tables always appear before referencing
 * tables (Message self-references are ordered topologically below).
 */
const TABLE_ORDER = [
  "User",
  "ChatFolder",
  "Session",
  "Device",
  "VerificationToken",
  "TwoFactorSecret",
  "EncryptionIdentity",
  "DeviceKey",
  "Subscription",
  "Conversation",
  "ConversationMember",
  "GroupInvitation",
  "FileAsset",
  "Message",
  "MessageAttachment",
  "MessageReaction",
  "MessageReadReceipt",
  "MessageDeliveryReceipt",
  "MessageEdit",
  "MessageDraft",
  "Contact",
  "BlockedUser",
  "Notification",
  "PushSubscription",
  "AIProvider",
  "AIModel",
  "AIConversation",
  "AIMessage",
  "AIUsage",
  "AIExecution",
  "UserAISettings",
  "AuditLog",
  "Report",
];

const PRIMARY_KEYS = {
  MessageReadReceipt: ["messageId", "userId"],
  MessageDeliveryReceipt: ["messageId", "userId"],
  MessageDraft: ["userId", "conversationId"],
};

const COMPOSITE_WHERE_KEYS = {
  MessageReadReceipt: "messageId_userId",
  MessageDeliveryReceipt: "messageId_userId",
  MessageDraft: "userId_conversationId",
};

const JSON_ARRAY_FIELDS = new Set(["recoveryJson", "entitiesJson"]);

const REQUIRED_PERFORMANCE_INDEXES = [
  "Notification_dataJson_reminder_idx",
  "Message_content_trgm_idx",
  "User_username_trgm_idx",
  "User_displayName_trgm_idx",
  "User_email_trgm_idx",
  "FileAsset_name_trgm_idx",
];

const MODELS = new Map(Prisma.dmmf.datamodel.models.map((m) => [m.name, m]));

// Verify the migration script table list matches the Prisma schema exactly.
{
  const schemaModels = new Set(MODELS.keys());
  const listed = new Set(TABLE_ORDER);
  if (schemaModels.size !== listed.size || [...schemaModels].some((m) => !listed.has(m))) {
    throw new Error("Internal error: TABLE_ORDER does not match Prisma schema models");
  }
}

function scalarFields(modelName) {
  const model = MODELS.get(modelName);
  if (!model) throw new Error(`Unknown Prisma model: ${modelName}`);
  return model.fields.filter((f) => f.kind === "scalar");
}

function primaryKeyFields(modelName) {
  return PRIMARY_KEYS[modelName] ?? ["id"];
}

const lowerFirst = (name) => name[0].toLowerCase() + name.slice(1);

// ---------------------------------------------------------------------------
// Source reading + validation
// ---------------------------------------------------------------------------

function readAndValidateSqlite(sqlitePath) {
  const db = new DatabaseSync(sqlitePath, { readOnly: true });
  try {
    const integrity = db.prepare("PRAGMA integrity_check").all();
    if (!integrity.every((row) => Object.values(row)[0] === "ok")) {
      throw new Error("SQLite integrity_check failed");
    }
    const fkCheck = db.prepare("PRAGMA foreign_key_check").all();
    if (fkCheck.length > 0) {
      throw new Error(`SQLite foreign_key_check found ${fkCheck.length} violation(s)`);
    }

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()
      .map((r) => String(r.name));
    const expectedTables = [...TABLE_ORDER].sort();
    const missing = expectedTables.filter((t) => !tables.includes(t));
    const unexpected = tables.filter((t) => !expectedTables.includes(t));
    if (missing.length > 0 || unexpected.length > 0) {
      throw new Error(
        `SQLite table set does not match Prisma schema (missing: ${missing.join(",") || "none"}; unexpected: ${unexpected.join(",") || "none"})`
      );
    }

    const rowsByTable = new Map();
    const sqliteFks = new Set();
    const sqlitePks = new Map();
    const sqliteUniques = new Map();

    for (const modelName of TABLE_ORDER) {
      const fields = scalarFields(modelName);
      const columns = db.prepare(`PRAGMA table_info("${modelName}")`).all();
      const columnNames = columns.map((c) => String(c.name)).sort();
      const fieldNames = fields.map((f) => f.name).sort();
      if (JSON.stringify(columnNames) !== JSON.stringify(fieldNames)) {
        throw new Error(
          `SQLite columns for ${modelName} do not match Prisma scalar fields (db: ${columnNames.join(",")}; schema: ${fieldNames.join(",")})`
        );
      }

      // Primary key column order.
      const pkCols = columns
        .filter((c) => Number(c.pk) > 0)
        .sort((a, b) => Number(a.pk) - Number(b.pk))
        .map((c) => String(c.name));
      sqlitePks.set(modelName, pkCols);

      // Unique indexes (excluding the primary key index itself).
      const uniqueIndexes = [];
      for (const idx of db.prepare(`PRAGMA index_list("${modelName}")`).all()) {
        if (!Number(idx.unique) || idx.origin === "pk") continue;
        const cols = db
          .prepare(`PRAGMA index_info("${String(idx.name).replace(/"/g, '""')}")`)
          .all()
          .sort((a, b) => Number(a.seqno) - Number(b.seqno))
          .map((c) => String(c.name));
        uniqueIndexes.push([...cols].sort().join("+"));
      }
      sqliteUniques.set(modelName, uniqueIndexes.sort());

      // Foreign-key edges.
      const fkRows = db.prepare(`PRAGMA foreign_key_list("${modelName}")`).all();
      for (const fk of fkRows) {
        sqliteFks.add(`${modelName}(${fk.from})->${fk.table}(${fk.to})`);
      }

      const rawRows = db.prepare(`SELECT * FROM "${modelName}"`).all();
      const pk = primaryKeyFields(modelName);
      const seenKeys = new Set();
      const converted = rawRows.map((raw, rowIndex) => {
        const out = {};
        for (const field of fields) {
          const rawValue = raw[field.name];
          out[field.name] = convertSqliteValue(modelName, field, rawValue, rowIndex);
        }
        const key = pk.map((f) => String(out[f])).join("|");
        if (seenKeys.has(key)) throw new Error(`Duplicate primary key in SQLite ${modelName}: ${pk.join(",")}`);
        seenKeys.add(key);
        return out;
      });
      rowsByTable.set(modelName, converted);
    }

    return { db, rowsByTable, sqliteFks, sqlitePks, sqliteUniques };
  } catch (err) {
    db.close();
    throw err;
  }
}

function expectedJsonKind(fieldName) {
  return JSON_ARRAY_FIELDS.has(fieldName) ? "array" : "object";
}

function convertSqliteValue(modelName, field, value, rowIndex) {
  const where = `${modelName} row ${rowIndex} column ${field.name}`;
  if (value === null || value === undefined) {
    if (field.isRequired) throw new Error(`${where}: NULL in required column`);
    return null;
  }

  switch (field.type) {
    case "String": {
      if (typeof value !== "string") throw new Error(`${where}: expected string, got ${typeof value}`);
      return value;
    }
    case "Int": {
      const n = typeof value === "bigint" ? Number(value) : value;
      if (typeof n !== "number" || !Number.isInteger(n)) throw new Error(`${where}: expected integer`);
      return n;
    }
    case "Float": {
      const n = typeof value === "bigint" ? Number(value) : value;
      if (typeof n !== "number" || !Number.isFinite(n)) throw new Error(`${where}: expected finite number`);
      return n;
    }
    case "Boolean": {
      if (value === 0 || value === 1) return Boolean(value);
      if (typeof value === "boolean") return value;
      throw new Error(`${where}: expected boolean stored as 0/1`);
    }
    case "DateTime": {
      let date;
      if (typeof value === "number" || typeof value === "bigint") {
        date = new Date(Number(value));
      } else if (typeof value === "string") {
        date = /^\d+$/.test(value) ? new Date(Number(value)) : new Date(value);
      } else {
        throw new Error(`${where}: unsupported DateTime storage (${typeof value})`);
      }
      if (Number.isNaN(date.getTime())) throw new Error(`${where}: invalid DateTime value`);
      return date;
    }
    case "Json": {
      if (typeof value !== "string") throw new Error(`${where}: JSON column must be stored as TEXT`);
      let parsed;
      try {
        parsed = JSON.parse(value);
      } catch {
        throw new Error(`${where}: malformed JSON`);
      }
      const kind = expectedJsonKind(field.name);
      if (kind === "array" && !Array.isArray(parsed)) {
        throw new Error(`${where}: expected JSON array`);
      }
      if (kind === "object" && (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))) {
        throw new Error(`${where}: expected JSON object`);
      }
      return parsed;
    }
    default:
      throw new Error(`${where}: unsupported Prisma scalar type ${field.type}`);
  }
}

/**
 * Order Message rows so self-references (replyToId / forwardFromId) always
 * point at an already-inserted row, independent of primary-key ordering.
 */
function topologicallySortMessages(rows) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const state = new Map(); // id -> 1 visiting, 2 done
  const ordered = [];
  const visit = (id, trail) => {
    if (state.get(id) === 2) return;
    if (state.get(id) === 1) throw new Error(`Cyclic message self-reference detected: ${trail.join("->")}->${id}`);
    const row = byId.get(id);
    if (!row) throw new Error(`Message dependency references missing id`);
    state.set(id, 1);
    for (const depField of ["replyToId", "forwardFromId"]) {
      const depId = row[depField];
      if (depId && depId !== id) {
        if (!byId.has(depId)) throw new Error(`Message ${depField} references missing message`);
        visit(depId, [...trail, id]);
      }
    }
    state.set(id, 2);
    ordered.push(row);
  };
  for (const row of rows) visit(row.id, []);
  return ordered;
}

function orderRowsForInsert(modelName, rows) {
  if (modelName === "Message") return topologicallySortMessages(rows);
  return rows;
}

// ---------------------------------------------------------------------------
// Value canonicalization + DB conversion
// ---------------------------------------------------------------------------

function canonicalJson(value) {
  if (value === null || value === undefined) return "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function canonicalFieldValue(field, value, side) {
  if (value === null || value === undefined) return "null";
  switch (field.type) {
    case "DateTime": {
      const date = value instanceof Date ? value : new Date(value);
      if (Number.isNaN(date.getTime())) throw new Error(`${side}: invalid DateTime for ${field.name}`);
      return date.toISOString();
    }
    case "Boolean":
      if (typeof value !== "boolean") throw new Error(`${side}: expected boolean for ${field.name}`);
      return value ? "true" : "false";
    case "Int":
    case "Float":
      if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${side}: expected number for ${field.name}`);
      return String(value);
    case "String":
      if (typeof value !== "string") throw new Error(`${side}: expected string for ${field.name}`);
      return value;
    case "Json":
      return canonicalJson(value);
    default:
      throw new Error(`${side}: unsupported field type ${field.type}`);
  }
}

function toDbRow(modelName, row) {
  const fields = scalarFields(modelName);
  const data = {};
  for (const field of fields) {
    const value = row[field.name];
    if (field.type === "Json" && !field.isRequired && value === null) {
      data[field.name] = Prisma.DbNull;
    } else {
      data[field.name] = value;
    }
  }
  return data;
}

function uniqueWhere(modelName, row) {
  const pk = primaryKeyFields(modelName);
  if (COMPOSITE_WHERE_KEYS[modelName]) {
    const compound = {};
    for (const f of pk) compound[f] = row[f];
    return { [COMPOSITE_WHERE_KEYS[modelName]]: compound };
  }
  return { id: row.id };
}

function rowKey(modelName, row) {
  return primaryKeyFields(modelName)
    .map((f) => (row[f] instanceof Date ? row[f].toISOString() : String(row[f])))
    .join("|");
}

// ---------------------------------------------------------------------------
// PostgreSQL helpers
// ---------------------------------------------------------------------------

async function withRetries(fn, label, attempts = 4) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const code = err && typeof err === "object" ? err.code : undefined;
      const transient = ["P1001", "P1002", "P1008", "P1017", "P2024", "P2028", "P2034"].includes(code);
      if (!transient || attempt === attempts) throw err;
      const delayMs = Math.min(4000, 250 * 2 ** (attempt - 1));
      console.warn(`[migrate] transient database error on ${label}; retrying (${attempt}/${attempts - 1}) in ${delayMs}ms`);
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw lastError;
}

async function checkTargetSchema(prisma) {
  const rows = await prisma.$queryRaw`
    SELECT table_name FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
  `;
  const present = new Set(rows.map((r) => String(r.table_name)));
  if (!present.has("_prisma_migrations")) {
    throw new Error("Target database has no Prisma migrations (_prisma_migrations missing). Run `npx prisma migrate deploy` first.");
  }
  const missing = TABLE_ORDER.filter((t) => !present.has(t));
  if (missing.length > 0) {
    throw new Error(`Target database is missing tables (${missing.join(",")}). Run \`npx prisma migrate deploy\` first.`);
  }
}

async function targetCounts(prisma) {
  const counts = {};
  for (const modelName of TABLE_ORDER) {
    counts[modelName] = await prisma[lowerFirst(modelName)].count();
  }
  return counts;
}

async function insertTable(prisma, modelName, rows, batchSize) {
  const ordered = orderRowsForInsert(modelName, rows);
  const delegate = lowerFirst(modelName);
  let written = 0;
  for (let offset = 0; offset < ordered.length; offset += batchSize) {
    const batch = ordered.slice(offset, offset + batchSize);
    const payloads = batch.map((row) => ({
      where: uniqueWhere(modelName, row),
      data: toDbRow(modelName, row),
    }));
    await withRetries(
      () =>
        prisma.$transaction(
          async (tx) => {
            for (const p of payloads) {
              await tx[delegate].upsert({ where: p.where, create: p.data, update: p.data });
            }
          },
          { timeout: 60000, maxWait: 15000 }
        ),
      `${modelName} batch @${offset}`
    );
    written += batch.length;
  }
  return written;
}

// ---------------------------------------------------------------------------
// Verification
// ---------------------------------------------------------------------------

async function verifyMigration(prisma, source) {
  const problems = [];
  const tables = {};

  // 1. Row counts + full row/column comparison keyed by PK.
  for (const modelName of TABLE_ORDER) {
    const fields = scalarFields(modelName);
    const pkFields = primaryKeyFields(modelName);
    const sourceRows = source.rowsByTable.get(modelName);

    const targetRows = await withRetries(
      () => prisma[lowerFirst(modelName)].findMany(),
      `verify ${modelName} read`
    );

    tables[modelName] = {
      sourceRows: sourceRows.length,
      targetRows: targetRows.length,
      matchedRows: 0,
    };
    if (sourceRows.length !== targetRows.length) {
      problems.push(`${modelName}: row count mismatch (sqlite=${sourceRows.length}, postgres=${targetRows.length})`);
    }

    const targetByKey = new Map();
    for (const row of targetRows) {
      const key = rowKey(modelName, row);
      if (targetByKey.has(key)) problems.push(`${modelName}: duplicate primary key in postgres (${pkFields.join(",")})`);
      targetByKey.set(key, row);
    }
    const sourceByKey = new Map();
    for (const row of sourceRows) {
      const key = rowKey(modelName, row);
      sourceByKey.set(key, row);
      const target = targetByKey.get(key);
      if (!target) {
        problems.push(`${modelName}: missing primary key in postgres`);
        continue;
      }
      let rowMatches = true;
      for (const field of fields) {
        let a;
        let b;
        try {
          a = canonicalFieldValue(field, row[field.name], "sqlite");
          b = canonicalFieldValue(field, target[field.name], "postgres");
        } catch (err) {
          problems.push(`${modelName}: ${err instanceof Error ? err.message : String(err)}`);
          rowMatches = false;
          break;
        }
        if (a !== b) {
          problems.push(`${modelName}: value mismatch in column ${field.name}`);
          rowMatches = false;
        }
      }
      if (rowMatches) tables[modelName].matchedRows++;
    }
    for (const key of targetByKey.keys()) {
      if (!sourceByKey.has(key)) problems.push(`${modelName}: unexpected row in postgres`);
    }
  }

  // 2. Foreign-key constraints: structural parity with SQLite.
  const pgFkRows = await prisma.$queryRaw`
    SELECT r.relname AS table_name, a.attname AS column_name, rc.relname AS foreign_table, fa.attname AS foreign_column
    FROM pg_constraint c
    JOIN pg_class r ON r.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = r.relnamespace AND n.nspname = 'public'
    JOIN LATERAL unnest(c.conkey, c.confkey) WITH ORDINALITY AS k(attnum, fattnum, ord) ON true
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
    JOIN pg_class rc ON rc.oid = c.confrelid
    JOIN pg_attribute fa ON fa.attrelid = c.confrelid AND fa.attnum = k.fattnum
    WHERE c.contype = 'f'
  `;
  const pgFks = new Set(
    pgFkRows.map((r) => `${r.table_name}(${r.column_name})->${r.foreign_table}(${r.foreign_column})`)
  );
  for (const fk of source.sqliteFks) {
    if (!pgFks.has(fk)) problems.push(`foreign key missing in postgres: ${fk}`);
  }
  for (const fk of pgFks) {
    if (!source.sqliteFks.has(fk)) problems.push(`unexpected foreign key in postgres: ${fk}`);
  }

  // 3. Primary keys: ordered column parity.
  const pgPkRows = await prisma.$queryRaw`
    SELECT t.relname AS table_name, a.attname AS column_name, k.ord
    FROM pg_index i
    JOIN pg_class t ON t.oid = i.indrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace AND n.nspname = 'public'
    CROSS JOIN LATERAL unnest(i.indkey::smallint[]) WITH ORDINALITY AS k(attnum, ord)
    JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
    WHERE i.indisprimary AND k.ord <= i.indnkeyatts
    ORDER BY t.relname, k.ord
  `;
  const pgPks = new Map();
  for (const r of pgPkRows) {
    const t = String(r.table_name);
    if (!pgPks.has(t)) pgPks.set(t, []);
    pgPks.get(t).push(String(r.column_name));
  }
  for (const modelName of TABLE_ORDER) {
    const expected = source.sqlitePks.get(modelName) ?? [];
    const actual = pgPks.get(modelName) ?? [];
    if (JSON.stringify(expected) !== JSON.stringify(actual)) {
      problems.push(`${modelName}: primary key mismatch (sqlite=${expected.join(",")}, postgres=${actual.join(",")})`);
    }
  }

  // 4. Unique constraints/indexes: parity with SQLite.
  const pgUniqueIndexRows = await prisma.$queryRaw`
    SELECT t.relname AS table_name, i.indexrelid::text AS index_id, a.attname AS column_name, k.ord
    FROM pg_index i
    JOIN pg_class t ON t.oid = i.indrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace AND n.nspname = 'public'
    CROSS JOIN LATERAL unnest(i.indkey::smallint[]) WITH ORDINALITY AS k(attnum, ord)
    JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
    WHERE i.indisunique AND NOT i.indisprimary AND k.ord <= i.indnkeyatts
    ORDER BY t.relname, i.indexrelid, k.ord
  `;
  const uniqueByTable = new Map();
  const indexCols = new Map();
  for (const r of pgUniqueIndexRows) {
    const key = `${r.table_name}:${r.index_id}`;
    if (!indexCols.has(key)) indexCols.set(key, { table: String(r.table_name), cols: [] });
    indexCols.get(key).cols.push(String(r.column_name));
  }
  for (const { table, cols } of indexCols.values()) {
    if (!uniqueByTable.has(table)) uniqueByTable.set(table, []);
    uniqueByTable.get(table).push([...cols].sort().join("+"));
  }
  for (const modelName of TABLE_ORDER) {
    const expected = source.sqliteUniques.get(modelName) ?? [];
    const actual = (uniqueByTable.get(modelName) ?? []).sort();
    if (JSON.stringify(expected) !== JSON.stringify(actual)) {
      problems.push(`${modelName}: unique constraints mismatch (sqlite=${expected.join("|")}, postgres=${actual.join("|")})`);
    }
  }

  // 5. Query-driven performance indexes exist.
  const indexNames = new Set(
    (await prisma.$queryRaw`SELECT indexname FROM pg_indexes WHERE schemaname = 'public'`).map((r) => String(r.indexname))
  );
  const missingIndexes = REQUIRED_PERFORMANCE_INDEXES.filter((name) => !indexNames.has(name));
  if (missingIndexes.length > 0) {
    problems.push(`performance indexes missing: ${missingIndexes.join(",")}`);
  }

  // 6. Applied migrations recorded.
  const migrations = await prisma.$queryRaw`
    SELECT migration_name, finished_at, rolled_back_at
    FROM _prisma_migrations
    ORDER BY started_at ASC
  `;
  const appliedMigrations = migrations
    .filter((m) => m.finished_at && !m.rolled_back_at)
    .map((m) => String(m.migration_name));
  if (appliedMigrations.length === 0) problems.push("no applied Prisma migrations recorded");

  const totalRows = Object.values(tables).reduce((sum, t) => sum + t.sourceRows, 0);
  const matchedRows = Object.values(tables).reduce((sum, t) => sum + t.matchedRows, 0);
  return {
    ok: problems.length === 0,
    problems,
    totals: {
      tables: TABLE_ORDER.length,
      sourceRows: totalRows,
      targetRows: Object.values(tables).reduce((sum, t) => sum + t.targetRows, 0),
      matchedRows,
      foreignKeys: pgFks.size,
      uniqueIndexes: [...uniqueByTable.values()].reduce((sum, list) => sum + list.length, 0),
      primaryKeys: pgPks.size,
      performanceIndexesChecked: REQUIRED_PERFORMANCE_INDEXES.length,
    },
    tables,
    foreignKeyEdges: [...pgFks].sort(),
    performanceIndexes: REQUIRED_PERFORMANCE_INDEXES,
    appliedMigrations,
  };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const startedAt = new Date().toISOString();

  if (!opts.backup) {
    throw new Error("--backup <verified-copy-of-source.db> is required so source integrity is verified before writing");
  }
  if (!existsSync(opts.sqlite)) throw new Error(`SQLite source not found: ${opts.sqlite}`);
  if (!existsSync(opts.backup)) throw new Error(`Backup file not found: ${opts.backup}`);

  const [sourceHash, backupHash] = await Promise.all([sha256File(opts.sqlite), sha256File(opts.backup)]);
  if (sourceHash !== backupHash) {
    throw new Error("Backup SHA-256 does not match the SQLite source file; refusing to migrate");
  }
  if (opts.expectSha256 && opts.expectSha256 !== sourceHash) {
    throw new Error("Source SHA-256 does not match --expect-sha256; refusing to migrate");
  }
  log(`source sha256=${sourceHash} size=${readFileSync(opts.sqlite).length} bytes (matches verified backup)`);

  const source = readAndValidateSqlite(opts.sqlite);
  const sourceCounts = Object.fromEntries(TABLE_ORDER.map((t) => [t, source.rowsByTable.get(t).length]));
  log(`sqlite validated: ${TABLE_ORDER.length} tables, ${Object.values(sourceCounts).reduce((a, b) => a + b, 0)} rows, integrity_check=ok, foreign_key_check=empty`);
  log("source validation: all JSON columns parsed as expected JSON objects/arrays; all DateTime/Boolean/Int types validated");

  const rawTargetUrl = (process.env.DIRECT_URL && process.env.DIRECT_URL.trim()) || process.env.DATABASE_URL;
  const targetUrl = parsePostgresUrl(rawTargetUrl, "DATABASE_URL");
  const targetSafe = describeDatabaseTarget(targetUrl.toString());
  log(`target=${targetSafe} mode=${opts.verifyOnly ? "verify-only" : opts.dryRun ? "dry-run" : "migrate"}`);

  const prisma = new PrismaClient({ datasourceUrl: targetUrl.toString(), errorFormat: "minimal" });
  let report;
  try {
    try {
      await prisma.$queryRaw`SELECT 1`;
    } catch (err) {
      throw new Error(`PostgreSQL is unavailable at ${targetSafe}: ${sanitizeError(err)}`);
    }
    await checkTargetSchema(prisma);
    const beforeCounts = await targetCounts(prisma);

    let written = null;
    if (!opts.dryRun && !opts.verifyOnly) {
      written = {};
      for (const modelName of TABLE_ORDER) {
        const rows = source.rowsByTable.get(modelName);
        const count = await insertTable(prisma, modelName, rows, opts.batchSize);
        written[modelName] = count;
        log(`migrated ${modelName}: ${count}/${rows.length} rows (batched upsert, idempotent)`);
      }
    }

    let verification = null;
    if (opts.dryRun) {
      log("dry-run complete: source validated against schema, no rows written, data comparison skipped");
    } else {
      verification = await verifyMigration(prisma, source);
      if (!verification.ok) {
        const preview = verification.problems.slice(0, 25).join("\n  - ");
        throw new Error(`Verification failed with ${verification.problems.length} problem(s):\n  - ${preview}`);
      }
    }

    const finishedAt = new Date().toISOString();
    report = {
      startedAt,
      finishedAt,
      mode: opts.verifyOnly ? "verify-only" : opts.dryRun ? "dry-run" : "migrate",
      source: {
        sqlitePath: opts.sqlite,
        sha256: sourceHash,
        bytes: readFileSync(opts.sqlite).length,
        backupPath: opts.backup,
        backupSha256: backupHash,
        integrityCheck: "ok",
        foreignKeyCheck: "empty",
      },
      target: { endpoint: targetSafe, database: "postgresql" },
      counts: {
        source: sourceCounts,
        targetBefore: beforeCounts,
        written,
        verified: verification
          ? Object.fromEntries(Object.entries(verification.tables).map(([k, v]) => [k, v.targetRows]))
          : null,
      },
      verification,
    };

    const reportPath = opts.report ?? resolve(root, "backups", `migration-report-${startedAt.replace(/[:.]/g, "-")}.json`);
    mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");

    if (verification) {
      log(`verification passed: ${verification.totals.matchedRows}/${verification.totals.sourceRows} rows matched across ${verification.totals.tables} tables`);
      log(`constraints verified: ${verification.totals.primaryKeys} primary keys, ${verification.totals.uniqueIndexes} unique indexes, ${verification.totals.foreignKeys} foreign keys`);
      log(`migrations applied: ${verification.appliedMigrations.join(", ")}`);
      log(`performance indexes verified: ${verification.performanceIndexes.join(", ")}`);
    }
    log(`report: ${reportPath}`);
  } finally {
    await prisma.$disconnect().catch(() => {});
    source.db.close();
  }
}

main().catch((err) => {
  console.error(`[migrate] FAILED: ${sanitizeError(err)}`);
  process.exit(1);
});
