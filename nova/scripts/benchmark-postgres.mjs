/**
 * PostgreSQL benchmark harness for Nova Messenger.
 *
 * SAFETY: this script TRUNCATES every public table in its target database and
 * seeds synthetic benchmark rows. It only runs against a database whose name
 * contains "benchmark" (unless --allow-non-benchmark is explicitly passed).
 *
 * Target selection:
 *   BENCHMARK_DATABASE_URL or --url  -> explicit benchmark database URL
 *   otherwise DATABASE_URL with the database name suffixed "_benchmark"
 *
 * Usage:
 *   node scripts/benchmark-postgres.mjs --url postgresql://.../nova_benchmark \
 *     --out benchmark-report.json [--runs 30]
 *
 * The target database must already have the Prisma migrations applied
 * (`DATABASE_URL=.../nova_benchmark npm run db:deploy`).
 */
import { PrismaClient } from "@prisma/client";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { parsePostgresUrl } from "../server/runtime-config.mjs";

const args = process.argv.slice(2);
function argValue(flag) {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}
const allowNonBenchmark = args.includes("--allow-non-benchmark");
const runsArg = Number(argValue("--runs") ?? 30);
const measuredRuns = Number.isFinite(runsArg) && runsArg >= 5 ? Math.floor(runsArg) : 30;

function deriveBenchmarkUrl() {
  if (argValue("--url")) return argValue("--url");
  if (process.env.BENCHMARK_DATABASE_URL) return process.env.BENCHMARK_DATABASE_URL;
  if (!process.env.DATABASE_URL) {
    throw new Error("BENCHMARK_DATABASE_URL, --url, or DATABASE_URL is required");
  }
  const base = parsePostgresUrl(process.env.DATABASE_URL, "DATABASE_URL");
  base.pathname = `${base.pathname.replace(/\/$/, "")}_benchmark`;
  return base.toString();
}

const targetUrl = deriveBenchmarkUrl();
const parsedTarget = parsePostgresUrl(targetUrl, "BENCHMARK_DATABASE_URL");
const targetDb = parsedTarget.pathname.replace(/^\//, "");
if (!/benchmark/i.test(targetDb) && !allowNonBenchmark) {
  console.error(
    `Refusing to truncate non-benchmark database "${targetDb}". Use a database name containing "benchmark" (e.g. nova_benchmark).`
  );
  process.exit(1);
}

const prisma = new PrismaClient({
  datasourceUrl: targetUrl,
  errorFormat: "minimal",
});

function round(n, digits = 3) {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

function summarizeSamples(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((a, b) => a + b, 0);
  const pct = (p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))];
  return {
    runs: sorted.length,
    minMs: round(sorted[0]),
    meanMs: round(sum / sorted.length),
    medianMs: round(pct(0.5)),
    p95Ms: round(pct(0.95)),
    maxMs: round(sorted[sorted.length - 1]),
  };
}

/** Runs warmup + measured iterations of an operation and returns wall-clock stats. */
async function timeOperation(name, fn, { warmup = 3, iterations = measuredRuns } = {}) {
  for (let i = 0; i < warmup; i++) await fn(i, true);

  const samples = [];
  let lastResult;
  for (let i = 0; i < iterations; i++) {
    const start = performance.now();
    lastResult = await fn(i, false);
    samples.push(performance.now() - start);
  }
  const summary = summarizeSamples(samples);
  return { name, ...summary, opsPerSec: round(1000 / summary.meanMs, 1), lastResult };
}

function extractPlanPayload(raw) {
  const row = Array.isArray(raw) ? raw[0] : raw;
  if (!row) return null;
  const value = typeof row === "object" ? Object.values(row)[0] : row;
  if (typeof value === "string") return JSON.parse(value);
  return value;
}

function summarizePlan(raw) {
  const payload = extractPlanPayload(raw);
  const roots = Array.isArray(payload) ? payload : [payload];
  const root = roots[0];
  if (!root?.Plan) return { error: "unrecognized EXPLAIN payload" };
  const indexes = [];
  const seqScans = [];
  let nodes = 0;
  let sharedHitBlocks = 0;
  let sharedReadBlocks = 0;
  let sharedDirtiedBlocks = 0;
  const walk = (node) => {
    nodes += 1;
    if (node["Index Name"]) indexes.push(node["Index Name"]);
    if (node["Node Type"] === "Seq Scan") seqScans.push(node["Relation Name"] ?? "(unknown)");
    sharedHitBlocks += node["Shared Hit Blocks"] ?? 0;
    sharedReadBlocks += node["Shared Read Blocks"] ?? 0;
    sharedDirtiedBlocks += node["Shared Dirtied Blocks"] ?? 0;
    for (const child of node.Plans ?? []) walk(child);
  };
  walk(root.Plan);
  return {
    planningTimeMs: round(root["Planning Time"] ?? 0),
    executionTimeMs: round(root["Execution Time"] ?? 0),
    topNodeType: root.Plan["Node Type"],
    topRows: root.Plan["Actual Rows"] ?? null,
    indexesUsed: [...new Set(indexes)],
    seqScans,
    sharedHitBlocks,
    sharedReadBlocks,
    sharedDirtiedBlocks,
    nodes,
  };
}

async function explainSql(sql) {
  const raw = await prisma.$queryRawUnsafe(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`);
  return summarizePlan(raw);
}

async function truncateAllTables() {
  const tables = await prisma.$queryRaw`
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'
    ORDER BY tablename
  `;
  if (tables.length === 0) throw new Error("No tables found; run `npm run db:deploy` against the benchmark database first.");
  const quoted = tables.map((t) => `"${t.tablename.replace(/"/g, '""')}"`).join(", ");
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${quoted} CASCADE`);
  return tables.length;
}

async function seedBenchmarkData() {
  const statements = [
    `INSERT INTO "User" ("id","email","username","displayName","updatedAt")
     SELECT 'bench_u_' || g, 'bench' || g || '@benchmark.nova', 'bench_user_' || g,
            'Benchmark User ' || g, now()
     FROM generate_series(1, 1000) g`,

    `INSERT INTO "Session" ("id","userId","tokenHash","expiresAt","lastActiveAt")
     SELECT 'bench_s_' || g, 'bench_u_' || (((g - 1) % 1000) + 1),
            'bench_token_hash_' || g,
            now() + interval '30 days',
            now() - (g || ' seconds')::interval
     FROM generate_series(1, 5000) g`,

    `INSERT INTO "Conversation" ("id","type","title","createdById","lastMessageAt","updatedAt")
     SELECT 'bench_c_' || g,
            CASE WHEN g <= 1200 THEN 'PRIVATE' ELSE 'GROUP' END,
            CASE WHEN g <= 1200 THEN NULL ELSE 'Benchmark Group ' || g END,
            'bench_u_1',
            now() - (g || ' minutes')::interval,
            now()
     FROM generate_series(1, 2000) g`,

    `INSERT INTO "Conversation" ("id","type","title","createdById","lastMessageAt","updatedAt")
     VALUES ('bench_write_c','PRIVATE',NULL,'bench_u_1',now(),now())`,

    // Primary benchmark user belongs to conversations 1..500 (OWNER), with the
    // last 250 messages in each conversation left unread (mixed senders).
    `INSERT INTO "ConversationMember" ("id","conversationId","userId","role","lastReadSeq")
     SELECT 'bench_m_' || g || '_1', 'bench_c_' || g, 'bench_u_1', 'OWNER',
            (g + 149500) - 25000
     FROM generate_series(1, 500) g`,

    `INSERT INTO "ConversationMember" ("id","conversationId","userId","role","lastReadSeq")
     SELECT 'bench_m_' || g || '_2', 'bench_c_' || g, 'bench_u_' || ((g % 998) + 2),
            'MEMBER', 0
     FROM generate_series(1, 500) g`,

    `INSERT INTO "ConversationMember" ("id","conversationId","userId","role","lastReadSeq")
     SELECT 'bench_m_' || g || '_1', 'bench_c_' || g, 'bench_u_2', 'OWNER', 0
     FROM generate_series(501, 2000) g`,

    `INSERT INTO "ConversationMember" ("id","conversationId","userId","role","lastReadSeq")
     SELECT 'bench_m_' || g || '_2', 'bench_c_' || g, 'bench_u_' || ((g % 597) + 403),
            'MEMBER', 0
     FROM generate_series(501, 2000) g`,

    `INSERT INTO "ConversationMember" ("id","conversationId","userId","role","lastReadSeq")
     VALUES ('bench_m_write_1','bench_write_c','bench_u_1','OWNER',0),
            ('bench_m_write_2','bench_write_c','bench_u_2','MEMBER',0)`,

    // 150,000 messages: 300 per conversation across the 500 conversations the
    // primary user belongs to. Every message seq is globally unique.
    `INSERT INTO "Message"
       ("id","conversationId","senderId","seq","type","content","entitiesJson","payloadJson","publishedAt","createdAt")
     SELECT 'bench_msg_' || g,
            'bench_c_' || (((g - 1) % 500) + 1),
            CASE WHEN ((g - 1) / 500)::int % 3 = 2 THEN 'bench_u_1'
                 ELSE 'bench_u_' || (((((g - 1) % 500) + 1) % 998) + 2) END,
            g,
            CASE WHEN g % 100 = 0 THEN 'POLL' WHEN g % 10 = 0 THEN 'IMAGE' ELSE 'TEXT' END,
            CASE WHEN g % 1500 = 0 THEN 'PostgreSQLMigrationChecklist document ' || g || ' 100% ready'
                 WHEN g % 7 = 0 THEN 'Meeting notes and project updates for engineering team ' || g
                 ELSE 'Hello team, quick message number ' || g || ' about deployment and product planning' END,
            '[]'::jsonb,
            CASE WHEN g % 50 = 0
                 THEN jsonb_build_object('poll', true, 'options', jsonb_build_array('yes','no'))
                 ELSE NULL END,
            now() - ((150000 - g) || ' seconds')::interval,
            now() - ((150000 - g) || ' seconds')::interval
     FROM generate_series(1, 150000) g`,

    // 200,000 notifications across 100 users so per-user feed queries are
    // selective and the JSONB reminder query has realistic volume.
    `INSERT INTO "Notification" ("id","userId","type","title","body","dataJson","readAt","createdAt")
     SELECT 'bench_n_' || g, 'bench_u_' || (((g - 1) % 100) + 1),
            CASE WHEN g % 4 = 0 THEN 'MESSAGE' ELSE 'SYSTEM' END,
            'Benchmark notification ' || g, 'Body ' || g,
            CASE WHEN g % 10 = 0
                 THEN jsonb_build_object('reminderAt', now(), 'kind', 'reminder')
                 ELSE jsonb_build_object('kind', 'message', 'conversationId', 'bench_c_' || ((g % 500) + 1)) END,
            CASE WHEN g % 3 = 0 THEN NULL ELSE now() - ((g % 1000) || ' seconds')::interval END,
            now() - ((200000 - g) || ' seconds')::interval
     FROM generate_series(1, 200000) g`,

    `INSERT INTO "AIConversation" ("id","userId","title","settingsJson","createdAt","updatedAt")
     SELECT 'bench_ai_c_' || g, 'bench_u_1', 'AI Conversation ' || g, '{}'::jsonb,
            now() - ((400 - g) || ' minutes')::interval,
            now() - (g || ' minutes')::interval
     FROM generate_series(1, 400) g`,

    `INSERT INTO "AIMessage" ("id","conversationId","role","content","model","toolJson","tokensIn","tokensOut","createdAt")
     SELECT 'bench_ai_m_' || g,
            'bench_ai_c_' || (((g - 1) % 400) + 1),
            CASE WHEN g % 2 = 0 THEN 'assistant' ELSE 'user' END,
            CASE WHEN g % 2 = 0 THEN 'Assistant response for benchmark history item ' || g
                 ELSE 'User question about benchmark history ' || g END,
            CASE WHEN g % 2 = 0 THEN 'benchmark-model' ELSE NULL END,
            CASE WHEN g % 20 = 0 THEN jsonb_build_object('tool', 'search', 'ok', true) ELSE NULL END,
            CASE WHEN g % 2 = 0 THEN 150 ELSE 20 END,
            CASE WHEN g % 2 = 0 THEN 80 ELSE 0 END,
            now() - ((40000 - g) || ' seconds')::interval
     FROM generate_series(1, 40000) g`,

    `ANALYZE "User", "Session", "Conversation", "ConversationMember", "Message",
             "Notification", "AIConversation", "AIMessage"`,
  ];

  for (const sql of statements) {
    await prisma.$executeRawUnsafe(sql);
  }
}

const PRIMARY_USER = "bench_u_1";
const WRITE_CONVERSATION = "bench_write_c";

async function writeOnce(prefix, runId) {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(734213004, 101)`;
    const max = await tx.message.aggregate({ _max: { seq: true } });
    const seq = (max._max.seq ?? 0) + 1;
    const now = new Date();
    const row = await tx.message.create({
      data: {
        id: `${prefix}_${runId}_${seq}`,
        conversationId: WRITE_CONVERSATION,
        senderId: PRIMARY_USER,
        seq,
        type: "TEXT",
        content: `benchmark write ${runId}`,
        publishedAt: now,
      },
      select: { id: true, seq: true },
    });
    await tx.conversation.update({
      where: { id: WRITE_CONVERSATION },
      data: { lastMessageAt: now },
    });
    await tx.conversationMember.updateMany({
      where: { conversationId: WRITE_CONVERSATION, userId: PRIMARY_USER },
      data: { lastReadSeq: row.seq },
    });
    return row;
  });
}

const LISTING_SQL = `
SELECT cm."conversationId", c."type", c."title", c."lastMessageAt",
       lm."id" AS "lastMessageId", left(lm."content", 120) AS "snippet",
       (SELECT count(*)::int FROM "Message" um
         WHERE um."conversationId" = cm."conversationId" AND um."deletedAt" IS NULL
           AND um.seq > cm."lastReadSeq" AND um."senderId" <> '${PRIMARY_USER}'
           AND (um."scheduledFor" IS NULL OR um."publishedAt" IS NOT NULL)) AS "unreadCount"
FROM "ConversationMember" cm
JOIN "Conversation" c ON c.id = cm."conversationId" AND c."deletedAt" IS NULL
LEFT JOIN LATERAL (
  SELECT m."id", m."content" FROM "Message" m
  WHERE m."conversationId" = cm."conversationId" AND m."deletedAt" IS NULL
    AND (m."scheduledFor" IS NULL OR m."publishedAt" IS NOT NULL OR m."senderId" = '${PRIMARY_USER}')
  ORDER BY m.seq DESC LIMIT 1
) lm ON true
WHERE cm."userId" = '${PRIMARY_USER}' AND cm."leftAt" IS NULL AND cm.archived = false
ORDER BY c."lastMessageAt" DESC NULLS LAST
LIMIT 50`;

const UNREAD_TOTAL_SQL = `
SELECT COALESCE(SUM(u.cnt), 0)::int AS "totalUnread"
FROM "ConversationMember" cm
LEFT JOIN LATERAL (
  SELECT count(*)::int AS cnt FROM "Message" m
  WHERE m."conversationId" = cm."conversationId" AND m."deletedAt" IS NULL
    AND m.seq > cm."lastReadSeq" AND m."senderId" <> '${PRIMARY_USER}'
    AND (m."scheduledFor" IS NULL OR m."publishedAt" IS NOT NULL)
) u ON true
WHERE cm."userId" = '${PRIMARY_USER}' AND cm."leftAt" IS NULL`;

const NOTIFICATION_LIST_SQL = `
SELECT "id", "type", "title", "body", "dataJson", "readAt", "createdAt"
FROM "Notification"
WHERE "userId" = '${PRIMARY_USER}' AND NOT ("dataJson" ? 'reminderAt')
ORDER BY "createdAt" DESC
LIMIT 50`;

const NOTIFICATION_COUNT_SQL = `
SELECT COUNT(*)::int AS "count"
FROM "Notification"
WHERE "userId" = '${PRIMARY_USER}' AND "readAt" IS NULL AND NOT ("dataJson" ? 'reminderAt')`;

const REMINDER_DUE_SQL = `
SELECT "id", "userId", "dataJson"
FROM "Notification"
WHERE "readAt" IS NULL AND "dataJson" ? 'reminderAt'
LIMIT 100`;

const convIds = Array.from({ length: 500 }, (_, i) => `bench_c_${i + 1}`);
const SEARCH_SQL = `
SELECT m."id", m.seq, m."conversationId", m."type", left(m.content, 160) AS snippet, m."createdAt"
FROM "Message" m
WHERE m."conversationId" IN (${convIds.map((id) => `'${id}'`).join(", ")})
  AND m."deletedAt" IS NULL
  AND m.content ILIKE '%MigrationChecklist%'
  AND (m."scheduledFor" IS NULL OR m."publishedAt" IS NOT NULL OR m."senderId" = '${PRIMARY_USER}')
ORDER BY m.seq DESC
LIMIT 50`;

const AI_HISTORY_LIST_QUERY = () => prisma.$queryRaw`
  SELECT c."id", c."title", c."modelId", c."updatedAt", lm."content" AS "lastMessage"
  FROM "AIConversation" c
  LEFT JOIN LATERAL (
    SELECT m."content" FROM "AIMessage" m
    WHERE m."conversationId" = c."id"
    ORDER BY m."createdAt" DESC
    LIMIT 1
  ) lm ON true
  WHERE c."userId" = ${PRIMARY_USER} AND c."deletedAt" IS NULL
  ORDER BY c."updatedAt" DESC`;

const AI_HISTORY_LIST_SQL = `
SELECT c."id", c."title", c."modelId", c."updatedAt", lm."content" AS "lastMessage"
FROM "AIConversation" c
LEFT JOIN LATERAL (
  SELECT m."content" FROM "AIMessage" m
  WHERE m."conversationId" = c."id"
  ORDER BY m."createdAt" DESC
  LIMIT 1
) lm ON true
WHERE c."userId" = '${PRIMARY_USER}' AND c."deletedAt" IS NULL
ORDER BY c."updatedAt" DESC`;

async function main() {
  const startedAt = new Date().toISOString();
  const versionRows = await prisma.$queryRaw`
    SELECT version() AS version, current_database() AS db,
           current_setting('server_version_num')::int AS version_num
  `;
  const serverVersion = versionRows[0]?.version ?? "unknown";
  if (!/PostgreSQL/.test(serverVersion)) throw new Error("Target is not PostgreSQL");

  const tableCount = await truncateAllTables();
  await seedBenchmarkData();

  const counts = await prisma.$queryRaw`
    SELECT
      (SELECT count(*)::int FROM "User") AS users,
      (SELECT count(*)::int FROM "Session") AS sessions,
      (SELECT count(*)::int FROM "Conversation") AS conversations,
      (SELECT count(*)::int FROM "ConversationMember") AS memberships,
      (SELECT count(*)::int FROM "Message") AS messages,
      (SELECT count(*)::int FROM "Notification") AS notifications,
      (SELECT count(*)::int FROM "AIConversation") AS ai_conversations,
      (SELECT count(*)::int FROM "AIMessage") AS ai_messages
  `;

  const results = [];
  const plans = {};

  // 1. Auth / session lookups
  results.push(
    await timeOperation("auth_user_by_email", () =>
      prisma.user.findUnique({
        where: { email: "bench500@benchmark.nova" },
        select: { id: true, email: true, displayName: true, privacyJson: true },
      })
    )
  );
  plans.auth_user_by_email = await explainSql(
    `SELECT "id", "email", "displayName", "privacyJson" FROM "User" WHERE "email" = 'bench500@benchmark.nova'`
  );

  results.push(
    await timeOperation("auth_session_by_token_hash", () =>
      prisma.session.findUnique({
        where: { tokenHash: "bench_token_hash_2500" },
        select: { id: true, userId: true, expiresAt: true, revokedAt: true },
      })
    )
  );
  plans.auth_session_by_token_hash = await explainSql(
    `SELECT "id", "userId", "expiresAt", "revokedAt" FROM "Session" WHERE "tokenHash" = 'bench_token_hash_2500'`
  );

  // 2. Conversation listing (including last-message lateral + unread per row)
  results.push(
    await timeOperation("conversation_listing", () => prisma.$queryRawUnsafe(LISTING_SQL))
  );
  plans.conversation_listing = await explainSql(LISTING_SQL);

  // 3. Message cursor pagination
  results.push(
    await timeOperation("message_pagination", () =>
      prisma.message.findMany({
        where: {
          conversationId: "bench_c_1",
          deletedAt: null,
          seq: { lt: 100001 },
          OR: [
            { scheduledFor: null },
            { publishedAt: { not: null } },
            { senderId: PRIMARY_USER },
          ],
        },
        orderBy: { seq: "desc" },
        take: 51,
        select: {
          id: true,
          seq: true,
          content: true,
          createdAt: true,
          sender: { select: { id: true, displayName: true, username: true, avatarFileId: true } },
        },
      })
    )
  );
  plans.message_pagination = await explainSql(`
    SELECT m."id", m.seq, m.content, m."createdAt"
    FROM "Message" m
    WHERE m."conversationId" = 'bench_c_1' AND m."deletedAt" IS NULL
      AND m.seq < 100001
      AND (m."scheduledFor" IS NULL OR m."publishedAt" IS NOT NULL OR m."senderId" = '${PRIMARY_USER}')
    ORDER BY m.seq DESC
    LIMIT 51`);

  // 4. Sequential writes through the same advisory-lock transaction as sendMessage
  results.push(
    await timeOperation(
      "message_write_sequential",
      (i) => writeOnce("bench_w", i),
      { warmup: 3, iterations: Math.min(50, measuredRuns * 2) }
    )
  );
  plans.write_max_seq_lookup = await explainSql(`SELECT COALESCE(max(seq), 0) AS max_seq FROM "Message"`);

  // 5. Unread message counts, notification feed/unread count, JSONB reminder query
  results.push(
    await timeOperation("unread_message_total", () => prisma.$queryRawUnsafe(UNREAD_TOTAL_SQL))
  );
  plans.unread_message_total = await explainSql(UNREAD_TOTAL_SQL);

  results.push(
    await timeOperation("unread_notifications_feed", async () => {
      const [notifications, unread] = await Promise.all([
        prisma.$queryRawUnsafe(NOTIFICATION_LIST_SQL),
        prisma.$queryRawUnsafe(NOTIFICATION_COUNT_SQL),
      ]);
      return { notifications: notifications.length, unread: Number(unread[0]?.count ?? 0) };
    })
  );
  plans.unread_notifications_feed = await explainSql(NOTIFICATION_COUNT_SQL);

  results.push(
    await timeOperation("reminder_due_jsonb", () => prisma.$queryRawUnsafe(REMINDER_DUE_SQL), {
      warmup: 3,
      iterations: Math.min(20, measuredRuns),
    })
  );
  plans.reminder_due_jsonb = await explainSql(REMINDER_DUE_SQL);

  // 6. Search (case-insensitive substring search via ILIKE + pg_trgm GIN)
  results.push(
    await timeOperation("message_search", () =>
      prisma.message.findMany({
        where: {
          conversationId: { in: convIds },
          deletedAt: null,
          content: { contains: "MigrationChecklist", mode: "insensitive" },
          OR: [
            { scheduledFor: null },
            { publishedAt: { not: null } },
            { senderId: PRIMARY_USER },
          ],
        },
        orderBy: { seq: "desc" },
        take: 50,
        select: {
          id: true,
          seq: true,
          conversationId: true,
          type: true,
          content: true,
          createdAt: true,
          sender: { select: { id: true, displayName: true, username: true, avatarFileId: true } },
          conversation: { select: { id: true, type: true, title: true } },
        },
      })
    )
  );
  plans.message_search = await explainSql(SEARCH_SQL);

  // 7. AI history listing (GET /api/ai/conversations lateral query) and message page
  results.push(
    await timeOperation("ai_history_list", () => AI_HISTORY_LIST_QUERY())
  );
  plans.ai_history_list = await explainSql(AI_HISTORY_LIST_SQL);

  results.push(
    await timeOperation("ai_history_messages", () =>
      prisma.aIMessage.findMany({
        where: { conversationId: "bench_ai_c_1" },
        orderBy: { createdAt: "desc" },
        take: 40,
        select: { id: true, role: true, content: true, tokensIn: true, tokensOut: true, createdAt: true },
      })
    )
  );
  plans.ai_history_messages = await explainSql(
    `SELECT "id", "role", "content", "createdAt" FROM "AIMessage" WHERE "conversationId" = 'bench_ai_c_1' ORDER BY "createdAt" DESC LIMIT 40`
  );

  // 8. Concurrent writes (10 workers x 10 writes, same advisory-lock transaction)
  const workers = 10;
  const perWorker = 10;
  const concurrentLatencies = [];
  const concurrentErrors = [];
  const concurrentStart = performance.now();
  await Promise.all(
    Array.from({ length: workers }, async (_, worker) => {
      for (let i = 0; i < perWorker; i++) {
        const t0 = performance.now();
        try {
          await writeOnce("bench_cw", `${worker}_${i}`);
          concurrentLatencies.push(performance.now() - t0);
        } catch (err) {
          concurrentErrors.push(err instanceof Error ? err.message : String(err));
        }
      }
    })
  );
  const concurrentWallMs = performance.now() - concurrentStart;
  const concurrentStats = await prisma.$queryRaw`
    SELECT count(*)::int AS inserted, count(DISTINCT seq)::int AS distinct_seqs
    FROM "Message" WHERE "id" LIKE 'bench_cw_%'
  `;
  const concurrentLatencySummary = summarizeSamples(concurrentLatencies);
  const concurrentWrite = {
    name: "message_write_concurrent",
    workers,
    writesRequested: workers * perWorker,
    writesSucceeded: concurrentLatencies.length,
    errors: concurrentErrors,
    wallMs: round(concurrentWallMs),
    throughputOpsPerSec: round(((workers * perWorker) / concurrentWallMs) * 1000, 1),
    latencyMs: concurrentLatencySummary,
    insertedRows: Number(concurrentStats[0]?.inserted ?? 0),
    distinctSeqs: Number(concurrentStats[0]?.distinct_seqs ?? 0),
  };

  // Record actual result sizes for honesty about what the benchmark selected.
  const resultRows = {
    conversation_listing_top50: (await prisma.$queryRawUnsafe(LISTING_SQL)).length,
    message_pagination_page: (
      await prisma.message.findMany({
        where: {
          conversationId: "bench_c_1",
          deletedAt: null,
          seq: { lt: 100001 },
          OR: [{ scheduledFor: null }, { publishedAt: { not: null } }, { senderId: PRIMARY_USER }],
        },
        take: 51,
        select: { id: true },
      })
    ).length,
    message_search_hits_returned: (await prisma.$queryRawUnsafe(SEARCH_SQL)).length,
    unread_message_total: Number((await prisma.$queryRawUnsafe(UNREAD_TOTAL_SQL))[0]?.totalUnread ?? 0),
    notifications_feed_rows: (await prisma.$queryRawUnsafe(NOTIFICATION_LIST_SQL)).length,
    notifications_unread_count: Number(
      (await prisma.$queryRawUnsafe(NOTIFICATION_COUNT_SQL))[0]?.count ?? 0
    ),
    reminder_due_rows: (await prisma.$queryRawUnsafe(REMINDER_DUE_SQL)).length,
    ai_history_conversations: (await AI_HISTORY_LIST_QUERY()).length,
    ai_history_messages_page: (
      await prisma.aIMessage.findMany({ where: { conversationId: "bench_ai_c_1" }, take: 40, select: { id: true } })
    ).length,
  };

  const report = {
    generatedAt: new Date().toISOString(),
    startedAt,
    target: {
      host: parsedTarget.hostname,
      port: parsedTarget.port || "5432",
      database: targetDb,
      serverVersion,
      serverVersionNum: versionRows[0]?.version_num ?? null,
    },
    methodology: {
      warmupRuns: 3,
      measuredRuns,
      note: "Wall-clock times are measured from Node around Prisma operations; plans are a separate EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) execution of the representative SQL and are not included in the timing samples. Synthetic benchmark dataset is seeded by this script into an isolated benchmark database.",
      writeNote: "message_write_sequential and message_write_concurrent run the same core transaction as sendMessage: pg_advisory_xact_lock(734213004,101), max(seq)+1 allocation, message INSERT, Conversation.lastMessageAt UPDATE, ConversationMember.lastReadSeq UPDATE.",
      explainSqlNote: "message_search timing uses Prisma `contains` + `mode: insensitive` (parameterized ILIKE); the EXPLAIN plan uses the equivalent literal query text.",
    },
    truncateTables: tableCount,
    dataset: counts[0],
    resultRows,
    benchmarks: results.map(({ lastResult: _lastResult, ...rest }) => rest),
    concurrentWrites: concurrentWrite,
    explainAnalyze: plans,
  };

  const outPath = argValue("--out");
  if (outPath) {
    const resolved = resolve(outPath);
    mkdirSync(dirname(resolved), { recursive: true });
    writeFileSync(resolved, JSON.stringify(report, null, 2), "utf8");
  }

  console.log(`PostgreSQL ${serverVersion}`);
  console.log(`Benchmark database: ${parsedTarget.hostname}:${parsedTarget.port || 5432}/${targetDb}`);
  console.log("Dataset:", report.dataset);
  console.log("\nBenchmarks (ms):");
  for (const row of report.benchmarks) {
    console.log(
      `  ${row.name.padEnd(30)} median=${row.medianMs} p95=${row.p95Ms} mean=${row.meanMs} min=${row.minMs} max=${row.maxMs} (n=${row.runs})`
    );
  }
  console.log(
    `  ${concurrentWrite.name.padEnd(30)} wall=${concurrentWrite.wallMs}ms throughput=${concurrentWrite.throughputOpsPerSec} ops/s median=${concurrentWrite.latencyMs.medianMs} p95=${concurrentWrite.latencyMs.p95Ms} succeeded=${concurrentWrite.writesSucceeded}/${concurrentWrite.writesRequested}`
  );
  console.log("\nEXPLAIN (ANALYZE, BUFFERS) summaries:");
  for (const [name, plan] of Object.entries(plans)) {
    if (plan.error) {
      console.log(`  ${name}: ERROR ${plan.error}`);
      continue;
    }
    console.log(
      `  ${name.padEnd(30)} exec=${plan.executionTimeMs}ms plan=${plan.planningTimeMs}ms top=${plan.topNodeType} rows=${plan.topRows} idx=[${plan.indexesUsed.join(", ")}] seqScans=[${plan.seqScans.join(", ")}] hit=${plan.sharedHitBlocks} read=${plan.sharedReadBlocks}`
    );
  }
  if (concurrentWrite.errors.length > 0) {
    console.error("Concurrent write errors:", concurrentWrite.errors);
    process.exitCode = 1;
  }
  if (concurrentWrite.insertedRows !== workers * perWorker) {
    console.error(
      `Concurrent write verification failed: inserted=${concurrentWrite.insertedRows}, expected=${workers * perWorker}`
    );
    process.exitCode = 1;
  }
  if (outPath) console.log(`\nReport written: ${resolve(outPath)}`);
}

try {
  await main();
} catch (err) {
  console.error("Benchmark failed:", err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
