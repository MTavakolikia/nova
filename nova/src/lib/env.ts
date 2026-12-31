import { z } from "zod";
import { parsePostgresUrl } from "../../server/runtime-config.mjs";

/**
 * Environment validation. The server fails fast on invalid or insecure
 * configuration instead of starting in a partially-secured state.
 */
const emptyToUndefined = (v: unknown) => (v === "" ? undefined : v);

const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
    APP_URL: z.string().url().default("http://localhost:3000"),
    DATABASE_URL: z.string().min(1, "DATABASE_URL is required (PostgreSQL connection URL)"),
    /** Optional direct (non-pooled) PostgreSQL URL used by migrations. */
    DIRECT_URL: z.string().optional().or(z.literal("")),
    DB_CONNECTION_LIMIT: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(100).optional()),
    DB_POOL_TIMEOUT_SECONDS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(120).optional()),
    DB_CONNECT_TIMEOUT_SECONDS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(60).optional()),
    SERVER_ENCRYPTION_KEY: z.string().min(32, "SERVER_ENCRYPTION_KEY must be at least 32 chars (openssl rand -hex 32)"),

    // Super admin bootstrap (server.js provisions this account on startup)
    SUPER_ADMIN_EMAIL: z.string().email().optional().or(z.literal("")),
    SUPER_ADMIN_USERNAME: z.string().regex(/^[a-zA-Z0-9_]{3,32}$/).optional().or(z.literal("")),
    SUPER_ADMIN_NAME: z.string().max(60).optional().or(z.literal("")),
    SUPER_ADMIN_PASSWORD: z.string().min(12).max(128).optional().or(z.literal("")),

    // Proxy / origin handling
    TRUST_PROXY: z.string().optional().or(z.literal("")),
    TRUSTED_ORIGINS: z.string().optional().or(z.literal("")),

    // Scheduler
    CRON_SECRET: z.string().optional().or(z.literal("")),
    ENABLE_INTERNAL_SCHEDULER: z.string().optional().or(z.literal("")),
    SCHEDULER_INTERVAL_MS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(10000).max(3600000).default(60000)),

    // Storage
    STORAGE_DRIVER: z.enum(["local", "s3"]).default("local"),
    STORAGE_LOCAL_DIR: z.string().default("./data/uploads"),
    S3_ENDPOINT: z.string().optional().or(z.literal("")),
    S3_REGION: z.string().optional().or(z.literal("")),
    S3_BUCKET: z.string().optional().or(z.literal("")),
    S3_ACCESS_KEY_ID: z.string().optional().or(z.literal("")),
    S3_SECRET_ACCESS_KEY: z.string().optional().or(z.literal("")),

    REDIS_URL: z.string().optional().or(z.literal("")),
    WS_MAX_CONNECTIONS_PER_USER: z.preprocess(
      emptyToUndefined,
      z.coerce.number().int().min(1).max(20).default(5)
    ),
    MALWARE_SCAN_URL: z.string().optional().or(z.literal("")),

    // Email / SMTP
    SMTP_HOST: z.string().optional().or(z.literal("")),
    SMTP_PORT: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(65535).default(587)),
    SMTP_USER: z.string().optional().or(z.literal("")),
    SMTP_PASSWORD: z.string().optional().or(z.literal("")),
    EMAIL_FROM: z.string().default("Nova <no-reply@nova.local>"),

    // AI providers
    OPENAI_API_KEY: z.string().optional().or(z.literal("")),
    OPENAI_BASE_URL: z.string().optional().or(z.literal("")),
    OPENAI_MODEL: z.string().optional().or(z.literal("")),
    ANTHROPIC_API_KEY: z.string().optional().or(z.literal("")),
    GEMINI_API_KEY: z.string().optional().or(z.literal("")),
    OPENROUTER_API_KEY: z.string().optional().or(z.literal("")),

    // Web push
    VAPID_PUBLIC_KEY: z.string().optional().or(z.literal("")),
    VAPID_PRIVATE_KEY: z.string().optional().or(z.literal("")),
    /** VAPID contact subject: mailto: or https: URL. */
    VAPID_SUBJECT: z.string().optional().or(z.literal("")),
  })
  .superRefine((env, ctx) => {
    // Database URLs must always be PostgreSQL URLs; SQLite/file URLs are
    // rejected explicitly (never silently fall back).
    try {
      parsePostgresUrl(env.DATABASE_URL, "DATABASE_URL");
    } catch (err) {
      ctx.addIssue({
        code: "custom",
        path: ["DATABASE_URL"],
        message: err instanceof Error ? err.message : "Invalid PostgreSQL DATABASE_URL",
      });
    }
    if (env.DIRECT_URL) {
      try {
        parsePostgresUrl(env.DIRECT_URL, "DIRECT_URL");
      } catch (err) {
        ctx.addIssue({
          code: "custom",
          path: ["DIRECT_URL"],
          message: err instanceof Error ? err.message : "Invalid PostgreSQL DIRECT_URL",
        });
      }
    }

    if (env.NODE_ENV !== "production") return;

    const weakKey =
      /(change[_-]?me|example|test[_-]?encryption|ci[_-]?only|placeholder)/i.test(env.SERVER_ENCRYPTION_KEY) ||
      env.SERVER_ENCRYPTION_KEY.length < 32;
    if (weakKey) {
      ctx.addIssue({
        code: "custom",
        path: ["SERVER_ENCRYPTION_KEY"],
        message: "SERVER_ENCRYPTION_KEY must be a strong 32+ byte secret in production (openssl rand -hex 32)",
      });
    }

    const adminMissing =
      !env.SUPER_ADMIN_EMAIL ||
      !env.SUPER_ADMIN_USERNAME ||
      !env.SUPER_ADMIN_PASSWORD ||
      /(change[_-]?me|example|placeholder)/i.test(env.SUPER_ADMIN_PASSWORD);
    if (adminMissing) {
      ctx.addIssue({
        code: "custom",
        path: ["SUPER_ADMIN_PASSWORD"],
        message:
          "SUPER_ADMIN_EMAIL, SUPER_ADMIN_USERNAME and a strong SUPER_ADMIN_PASSWORD are required in production",
      });
    }

    if (!env.CRON_SECRET || env.CRON_SECRET.length < 16 || /change[_-]?me/i.test(env.CRON_SECRET)) {
      ctx.addIssue({
        code: "custom",
        path: ["CRON_SECRET"],
        message: "CRON_SECRET must be set to a strong secret (16+ chars) in production",
      });
    }

    if (env.STORAGE_DRIVER === "s3") {
      const required = [
        "S3_ENDPOINT",
        "S3_REGION",
        "S3_BUCKET",
        "S3_ACCESS_KEY_ID",
        "S3_SECRET_ACCESS_KEY",
      ] as const;
      for (const key of required) {
        if (!env[key]) {
          ctx.addIssue({
            code: "custom",
            path: [key],
            message: `${key} is required when STORAGE_DRIVER=s3`,
          });
        }
      }
    }
  });

export type Env = z.infer<typeof envSchema>;

let cached: Env | null = null;

export function getEnv(): Env {
  if (cached) return cached;
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid environment configuration — ${issues}`);
  }
  cached = parsed.data;
  return cached;
}

export const isProd = () => process.env.NODE_ENV === "production";
