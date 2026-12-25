import { afterAll, describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db";
import { hashPassword } from "@/server/auth/password";
import { ensureSavedConversation, createPrivateConversation } from "@/server/services/conversations";
import { sendMessage } from "@/server/services/messages";
import {
  describeDatabaseTarget,
  getMigrationDatabaseUrl,
  getRuntimeDatabaseUrl,
  parsePostgresUrl,
  validateRuntimeEnvironment,
} from "../../server/runtime-config.mjs";

const createdUserIds: string[] = [];
const createdConversationIds: string[] = [];

afterAll(async () => {
  if (createdUserIds.length > 0) {
    await prisma.conversation.deleteMany({
      where: { members: { some: { userId: { in: createdUserIds } } } },
    });
    await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
  }
  await prisma.$disconnect();
});

async function createTestUser(prefix: string) {
  const user = await prisma.user.create({
    data: {
      email: `${prefix}@db-reliability.test`,
      username: prefix,
      displayName: `DB ${prefix}`,
      passwordHash: await hashPassword("DbReliability!Pass2026"),
    },
    select: { id: true },
  });
  createdUserIds.push(user.id);
  return user;
}

const asProcessEnv = (values: Record<string, string | undefined>) =>
  values as unknown as NodeJS.ProcessEnv;

describe("database runtime configuration", () => {
  it("accepts PostgreSQL URLs and rejects SQLite/file URLs with safe errors", () => {
    const valid = parsePostgresUrl(
      "postgresql://nova:super_secret_password@127.0.0.1:5432/nova",
      "DATABASE_URL"
    );
    expect(valid.protocol).toBe("postgresql:");
    expect(valid.hostname).toBe("127.0.0.1");
    expect(valid.port).toBe("5432");
    expect(valid.pathname).toBe("/nova");

    for (const bad of ["file:./dev.db", "file:../../db/custom.db", "sqlite:./dev.db"]) {
      expect(() => parsePostgresUrl(bad, "DATABASE_URL")).toThrow(
        /must use the postgresql:\/\/ or postgres:\/\/ protocol; SQLite\/file URLs are not supported/
      );
    }
    expect(() => parsePostgresUrl("", "DATABASE_URL")).toThrow(/required/);
    expect(() => parsePostgresUrl("mysql://user:pass@localhost/db", "DATABASE_URL")).toThrow(
      /SQLite\/file URLs are not supported/
    );
    expect(() => parsePostgresUrl("postgresql://user:pass@localhost:5432", "DATABASE_URL")).toThrow(
      /database name/
    );
    expect(() => parsePostgresUrl("not a url", "DATABASE_URL")).toThrow(/valid PostgreSQL/);
  });

  it("never exposes credentials in target descriptions or validation errors", () => {
    const target = describeDatabaseTarget(
      "postgresql://nova:super_secret_password@db.example.test:6543/nova_prod"
    );
    expect(target).toBe("db.example.test:6543/nova_prod");
    expect(target).not.toContain("super_secret_password");
    expect(target).not.toContain("nova:");

    try {
      parsePostgresUrl("file:./super_secret_password.db", "DATABASE_URL");
      throw new Error("expected parse failure");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      expect(message).toContain("DATABASE_URL");
      expect(message).not.toContain("super_secret_password");
    }
  });

  it("applies bounded pool defaults and preserves explicit connection parameters", () => {
    const withDefaults = new URL(
      getRuntimeDatabaseUrl(
        "postgresql://nova:secret@localhost:5432/nova",
        asProcessEnv({
          DB_CONNECTION_LIMIT: "7",
          DB_POOL_TIMEOUT_SECONDS: "20",
          DB_CONNECT_TIMEOUT_SECONDS: "9",
        })
      )
    );
    expect(withDefaults.searchParams.get("connection_limit")).toBe("7");
    expect(withDefaults.searchParams.get("pool_timeout")).toBe("20");
    expect(withDefaults.searchParams.get("connect_timeout")).toBe("9");

    const explicit = new URL(
      getRuntimeDatabaseUrl(
        "postgresql://nova:secret@localhost:5432/nova?connection_limit=3&pool_timeout=45",
        asProcessEnv({})
      )
    );
    expect(explicit.searchParams.get("connection_limit")).toBe("3");
    expect(explicit.searchParams.get("pool_timeout")).toBe("45");
    expect(explicit.searchParams.get("connect_timeout")).toBe("5");

    expect(() =>
      getRuntimeDatabaseUrl(
        "postgresql://nova:secret@localhost:5432/nova",
        asProcessEnv({ DB_CONNECTION_LIMIT: "0" })
      )
    ).toThrow(/DB_CONNECTION_LIMIT/);
    expect(() =>
      getRuntimeDatabaseUrl(
        "postgresql://nova:secret@localhost:5432/nova",
        asProcessEnv({ DB_POOL_TIMEOUT_SECONDS: "999" })
      )
    ).toThrow(/DB_POOL_TIMEOUT_SECONDS/);
  });

  it("prefers DIRECT_URL for migrations and falls back to DATABASE_URL", () => {
    const direct = getMigrationDatabaseUrl(
      asProcessEnv({
        DATABASE_URL: "postgresql://nova:poolpass@pooler.example:6432/nova",
        DIRECT_URL: "postgresql://nova:directpass@db.example:5432/nova",
      })
    );
    expect(new URL(direct).hostname).toBe("db.example");

    const fallback = getMigrationDatabaseUrl(
      asProcessEnv({
        DATABASE_URL: "postgresql://nova:poolpass@pooler.example:6432/nova",
      })
    );
    expect(new URL(fallback).hostname).toBe("pooler.example");
  });

  it("fails fast on invalid runtime environment configuration", () => {
    const baseEnv: Record<string, string> = {
      NODE_ENV: "test",
      DATABASE_URL: "postgresql://nova:secret@127.0.0.1:5432/nova_test",
      APP_URL: "http://localhost:3000",
      SERVER_ENCRYPTION_KEY: "test_encryption_key_for_database_tests_0123456789",
    };
    expect(() => validateRuntimeEnvironment(asProcessEnv(baseEnv))).not.toThrow();
    expect(() =>
      validateRuntimeEnvironment(asProcessEnv({ ...baseEnv, DATABASE_URL: "file:./test.db" }))
    ).toThrow(/SQLite\/file URLs are not supported/);
    expect(() =>
      validateRuntimeEnvironment(asProcessEnv({ ...baseEnv, DIRECT_URL: "sqlite:./other.db" }))
    ).toThrow(/DIRECT_URL/);
    expect(() =>
      validateRuntimeEnvironment(asProcessEnv({ ...baseEnv, DATABASE_URL: "" }))
    ).toThrow(/DATABASE_URL/);
  });
});

describe("PostgreSQL client singleton", () => {
  it("reuses one PrismaClient across module evaluations / hot reload", async () => {
    const first = await import("@/server/db");
    const second = await import("@/server/db");
    expect(first.prisma).toBe(prisma);
    expect(second.prisma).toBe(prisma);
    const holder = globalThis as unknown as { __novaPrismaClient?: unknown };
    expect(holder.__novaPrismaClient).toBe(prisma);
  });
});

describe("PostgreSQL reliability and data integrity", () => {
  it("connects to PostgreSQL 17+ with PostgreSQL-only server metadata", async () => {
    const rows = await prisma.$queryRaw<{ version: string; db: string }[]>`
      SELECT version() AS version, current_database() AS db
    `;
    expect(rows[0]?.version).toMatch(/PostgreSQL/);
    const major = Number(rows[0]?.version.match(/PostgreSQL (\d+)/)?.[1] ?? 0);
    expect(major).toBeGreaterThanOrEqual(17);
    expect(rows[0]?.db).toMatch(/_test$/);
  });

  it("stores JSON columns as native JSONB and round-trips nested objects/arrays", async () => {
    const colType = await prisma.$queryRaw<{ data_type: string }[]>`
      SELECT data_type FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'User' AND column_name = 'privacyJson'
    `;
    expect(colType[0]?.data_type).toBe("jsonb");

    const privacy = {
      lastSeen: "contacts",
      profilePhoto: "everyone",
      onlineStatus: true,
      nested: { readReceipts: { mode: "matches" } },
    };
    const user = await prisma.user.create({
      data: {
        email: "jsonb-roundtrip@db-reliability.test",
        username: "jsonb_roundtrip",
        displayName: "JSONB Roundtrip",
        privacyJson: privacy,
        prefsJson: { theme: "dark", locale: "fa", tags: ["a", "b"] },
      },
    });
    createdUserIds.push(user.id);
    expect(user.privacyJson).toEqual(privacy);
    const reloaded = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(reloaded.privacyJson).toEqual(privacy);
    expect(reloaded.prefsJson).toEqual({ theme: "dark", locale: "fa", tags: ["a", "b"] });
  });

  it("handles nullable JSONB with Prisma.DbNull, objects, and raw JSONB existence queries", async () => {
    const user = await createTestUser("dbjson");
    const conv = await prisma.conversation.create({
      data: { type: "SAVED", members: { create: { userId: user.id, role: "OWNER" } } },
      select: { id: true },
    });
    createdConversationIds.push(conv.id);

    const msg = await prisma.message.create({
      data: {
        conversationId: conv.id,
        senderId: user.id,
        seq: 900_000_001,
        type: "POLL",
        content: "poll",
        payloadJson: Prisma.DbNull,
      },
    });
    expect(msg.payloadJson).toBeNull();

    const updated = await prisma.message.update({
      where: { id: msg.id },
      data: { payloadJson: { question: "Ready?", options: ["yes", "no"] } },
    });
    expect(updated.payloadJson).toEqual({ question: "Ready?", options: ["yes", "no"] });

    const cleared = await prisma.message.update({
      where: { id: msg.id },
      data: { payloadJson: Prisma.DbNull },
    });
    expect(cleared.payloadJson).toBeNull();

    const notif = await prisma.notification.create({
      data: {
        userId: user.id,
        type: "SYSTEM",
        title: "Reminder",
        dataJson: { reminderAt: new Date().toISOString(), conversationId: conv.id },
      },
    });
    const exists = await prisma.$queryRaw<{ has_reminder: boolean }[]>`
      SELECT ("dataJson" ? 'reminderAt') AS has_reminder
      FROM "Notification" WHERE id = ${notif.id}
    `;
    expect(exists[0]?.has_reminder).toBe(true);
    const missing = await prisma.$queryRaw<{ has_reminder: boolean }[]>`
      SELECT ("dataJson" ? 'notAPresentKey') AS has_reminder
      FROM "Notification" WHERE id = ${notif.id}
    `;
    expect(missing[0]?.has_reminder).toBe(false);

    await prisma.notification.delete({ where: { id: notif.id } });
    await prisma.message.delete({ where: { id: msg.id } });
  });

  it("rolls back transactions atomically on error", async () => {
    const email = "rollback@db-reliability.test";
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.user.create({
          data: {
            email,
            username: "rollback_user",
            displayName: "Rollback User",
            passwordHash: "not-used",
          },
        });
        await tx.auditLog.create({
          data: { userId: null, action: "ROLLBACK_TEST", metaJson: { step: 1 } },
        });
        throw new Error("force rollback");
      })
    ).rejects.toThrow("force rollback");

    expect(await prisma.user.findUnique({ where: { email } })).toBeNull();
    const logs = await prisma.auditLog.findMany({ where: { action: "ROLLBACK_TEST" } });
    expect(logs).toHaveLength(0);
  });

  it("serializes concurrent message seq allocation across transactions (advisory lock)", async () => {
    const alice = await createTestUser("dbconca");
    const bob = await createTestUser("dbconcb");
    await ensureSavedConversation(alice.id);
    const conversationId = await createPrivateConversation(alice.id, bob.id);
    createdConversationIds.push(conversationId);

    const total = 12;
    const results = await Promise.all(
      Array.from({ length: total }, (_, i) =>
        sendMessage(conversationId, alice.id, {
          type: "TEXT",
          content: `concurrent-msg-${i}`,
          attachmentIds: [],
        })
      )
    );
    const seqs = results.map((m) => m.seq).sort((a, b) => a - b);
    expect(new Set(seqs).size).toBe(total);
    for (let i = 1; i < seqs.length; i++) {
      expect(seqs[i]!).toBe((seqs[i - 1] ?? 0) + 1);
    }

    const stored = await prisma.message.findMany({
      where: { conversationId },
      select: { seq: true },
      orderBy: { seq: "asc" },
    });
    expect(stored.map((m) => m.seq)).toEqual(seqs);
    expect(await prisma.message.count({ where: { conversationId } })).toBe(total);
  });

  it("supports case-insensitive PostgreSQL substring search in conversation scope", async () => {
    const alice = await createTestUser("dbsearcha");
    const bob = await createTestUser("dbsearchb");
    await ensureSavedConversation(alice.id);
    const conversationId = await createPrivateConversation(alice.id, bob.id);
    createdConversationIds.push(conversationId);

    await sendMessage(conversationId, alice.id, {
      type: "TEXT",
      content: "PostgreSQL Migration Checklist",
      attachmentIds: [],
    });
    const { searchMessages } = await import("@/server/services/messages");
    const hits = await searchMessages(bob.id, "migration checklist");
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]?.snippet).toMatch(/Migration Checklist/i);
  });
});
