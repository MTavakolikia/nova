/**
 * Shared runtime configuration helpers for both the plain Node server modules
 * (server.js, server/ws/*) and the TypeScript application code.
 *
 * PostgreSQL is the only supported database. Connection strings are validated
 * strictly at startup and are never logged (credentials are never included in
 * error messages or log entries).
 */

const ALLOWED_NODE_ENVS = new Set(["development", "production", "test"]);

/**
 * Parse and validate a PostgreSQL connection URL. Throws a safe error message
 * that names the variable but never echoes the URL or its credentials.
 */
export function parsePostgresUrl(raw, label = "DATABASE_URL") {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    throw new Error(`${label} is required and must be a PostgreSQL connection URL`);
  }
  const value = raw.trim();
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${label} must be a valid PostgreSQL connection URL`);
  }
  if (url.protocol !== "postgresql:" && url.protocol !== "postgres:") {
    throw new Error(
      `${label} must use the postgresql:// or postgres:// protocol; SQLite/file URLs are not supported`
    );
  }
  if (!url.hostname) {
    throw new Error(`${label} must include a database host`);
  }
  const database = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
  if (!database) {
    throw new Error(`${label} must include a database name`);
  }
  return url;
}

function numericEnv(raw, label, fallback, min, max) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`${label} must be an integer between ${min} and ${max}`);
  }
  return n;
}

/**
 * Build the runtime (application) connection URL with bounded pool defaults.
 * Explicit query parameters already present in DATABASE_URL always win.
 * Prisma connection-pool parameters: connection_limit, pool_timeout (seconds).
 */
export function getRuntimeDatabaseUrl(raw = process.env.DATABASE_URL, env = process.env) {
  const url = parsePostgresUrl(raw);
  const defaults = {
    connection_limit: numericEnv(env.DB_CONNECTION_LIMIT, "DB_CONNECTION_LIMIT", 10, 1, 100),
    pool_timeout: numericEnv(env.DB_POOL_TIMEOUT_SECONDS, "DB_POOL_TIMEOUT_SECONDS", 10, 1, 120),
    connect_timeout: numericEnv(env.DB_CONNECT_TIMEOUT_SECONDS, "DB_CONNECT_TIMEOUT_SECONDS", 5, 1, 60),
  };
  for (const [key, value] of Object.entries(defaults)) {
    if (!url.searchParams.has(key)) url.searchParams.set(key, String(value));
  }
  return url.toString();
}

/** Direct (non-pooled) URL used by Prisma Migrate when DIRECT_URL is set. */
export function getMigrationDatabaseUrl(env = process.env) {
  return env.DIRECT_URL && String(env.DIRECT_URL).trim()
    ? parsePostgresUrl(env.DIRECT_URL, "DIRECT_URL").toString()
    : parsePostgresUrl(env.DATABASE_URL, "DATABASE_URL").toString();
}

/** Safe target description (host/database only, never credentials). */
export function describeDatabaseTarget(raw = process.env.DATABASE_URL) {
  try {
    const url = parsePostgresUrl(raw);
    const database = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
    return `${url.hostname}:${url.port || "5432"}/${database}`;
  } catch {
    return "invalid-database-url";
  }
}

/**
 * Fail-fast validation called by server.js before accepting traffic. Mirrors
 * the important production checks in src/lib/env.ts so a misconfigured server
 * never starts in a partially secured state.
 */
export function validateRuntimeEnvironment(env = process.env) {
  const nodeEnv = env.NODE_ENV || "development";
  if (!ALLOWED_NODE_ENVS.has(nodeEnv)) {
    throw new Error("NODE_ENV must be development, production or test");
  }

  parsePostgresUrl(env.DATABASE_URL, "DATABASE_URL");
  if (env.DIRECT_URL && String(env.DIRECT_URL).trim()) {
    parsePostgresUrl(env.DIRECT_URL, "DIRECT_URL");
  }
  // Validates DB tuning variables and parses the runtime URL.
  getRuntimeDatabaseUrl(env.DATABASE_URL, env);

  const key = env.SERVER_ENCRYPTION_KEY ?? "";
  if (key.length < 32) {
    throw new Error("SERVER_ENCRYPTION_KEY must be at least 32 characters (openssl rand -hex 32)");
  }
  if (!env.APP_URL || !/^https?:\/\//i.test(env.APP_URL)) {
    throw new Error("APP_URL must be a valid http(s) URL");
  }

  if (nodeEnv === "production") {
    const weakKey =
      /(change[_-]?me|example|test[_-]?encryption|ci[_-]?only|placeholder)/i.test(key) ||
      key.length < 32;
    if (weakKey) {
      throw new Error("SERVER_ENCRYPTION_KEY must be a strong 32+ byte secret in production");
    }
    const adminMissing =
      !env.SUPER_ADMIN_EMAIL ||
      !env.SUPER_ADMIN_USERNAME ||
      !env.SUPER_ADMIN_PASSWORD ||
      /(change[_-]?me|example|placeholder)/i.test(env.SUPER_ADMIN_PASSWORD);
    if (adminMissing) {
      throw new Error(
        "SUPER_ADMIN_EMAIL, SUPER_ADMIN_USERNAME and a strong SUPER_ADMIN_PASSWORD are required in production"
      );
    }
    const cron = env.CRON_SECRET ?? "";
    if (cron.length < 16 || /change[_-]?me/i.test(cron)) {
      throw new Error("CRON_SECRET must be set to a strong secret (16+ chars) in production");
    }
  }
}
