# PostgreSQL migration and operations

Nova Messenger supports **PostgreSQL 17+ only** as its runtime database.
SQLite and `file:` URLs are rejected during environment validation; there is no
silent fallback. Prisma ORM and the original domain model/relations are kept.

## 1. Why PostgreSQL

- **Concurrency and multiple app instances:** real server-side transactions,
  row locking, and transaction-scoped advisory locks for message sequence
  allocation. SQLite serializes writers at file level and cannot back multiple
  application instances safely.
- **Data types:** native `jsonb` for settings, payloads, tool metadata, and
  permission flags; real booleans, timestamps, and integer types.
- **Indexing and query planning:** partial GIN indexes for JSONB existence
  checks, GIN trigram indexes for case-insensitive substring search, composite
  B-tree indexes for pagination and lookups, and `EXPLAIN (ANALYZE, BUFFERS)`
  verification.
- **Operations:** online-friendly `pg_dump`/`pg_restore`, WAL/PITR with managed
  services or pgBackRest/pgBackWal, point-in-time recovery, and standard managed
  PostgreSQL offerings.

## 2. Configuration and fail-fast behavior

Environment variables (see `.env.example`):

| Variable | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | yes | `postgresql://` (or `postgres://`) URL for the runtime application pool |
| `DIRECT_URL` | optional | Direct, non-pooled PostgreSQL URL used by Prisma Migrate; falls back to `DATABASE_URL` when blank |
| `DB_CONNECTION_LIMIT` | no | Prisma runtime pool size per process (default `10`, bounds `1-100`) |
| `DB_POOL_TIMEOUT_SECONDS` | no | Seconds to wait for a pooled connection (default `10`, bounds `1-120`) |
| `DB_CONNECT_TIMEOUT_SECONDS` | no | Seconds for startup/TCP connect (default `5`, bounds `1-60`) |

Validation points:

- `server.js` calls `validateRuntimeEnvironment()` **before** starting Next.js
  or accepting traffic. Invalid/missing URLs, `file:`/SQLite URLs, bad pool
  settings, or insecure production secrets terminate startup with a safe error
  and exit code `1`.
- `server.js` also executes `SELECT 1` before listening. If PostgreSQL is
  unreachable, the process exits with a clear `database_unavailable` log entry
  (target host/database only, never credentials).
- `src/lib/env.ts` (zod) validates the same PostgreSQL URL rules for Next.js
  route/runtime code, including optional `DIRECT_URL`.
- `server/runtime-config.mjs` centralizes URL parsing, pool defaults,
  migration URL selection, and credential-free target descriptions. Connection
  strings are passed to Prisma/pg tools via environment variables and are never
  printed or embedded in error messages.

### Connection management

- **One `PrismaClient` per Node process.** `src/server/db.ts` stores the client
  on `globalThis.__novaPrismaClient`; `server/ws/auth.mjs` shares the same
  instance, and Next.js hot reloads reuse it instead of leaking connection
  pools.
- Pool limits/timeouts are applied to the runtime URL by
  `getRuntimeDatabaseUrl()`; explicit URL query parameters win over defaults.
- `server.js` performs graceful shutdown on `SIGTERM`/`SIGINT`: stops accepting
  traffic, drains/closes WebSocket clients, then calls `prisma.$disconnect()`
  so the process exits cleanly and releases connections.
- **PgBouncer evaluation:** not deployed in this repository and **not verified**
  in this workspace. With one `PrismaClient` per process and a default pool of
  10, PgBouncer is unnecessary for the supported single-replica topology. If a
  future multi-replica deployment introduces it, use a direct `DIRECT_URL` for
  Prisma Migrate (transaction-mode poolers cannot run migrations), configure
  Prisma's documented pooler connection parameters, and verify interactive
  transactions/advisory locks and session-dependent behavior against the chosen
  pooler mode before claiming compatibility. Do not place a transaction-mode
  pooler in front of migrations.

## 3. Schema and query-driven indexes

`prisma/schema.prisma` targets `postgresql`. All 33 models, relations, foreign
keys, cascades, unique constraints, and IDs are preserved from the original
schema. JSON model fields use Prisma `Json` → PostgreSQL `jsonb`; nullable JSON
uses `Prisma.DbNull` when clearing a value.

Baseline migration: `prisma/migrations/20261225000000_postgres_baseline`.
Query index/extension migration: `prisma/migrations/20261225000001_postgres_query_indexes`.
Default alignment migration: `prisma/migrations/20261225000002_fix_chat_folder_emoji_default`
(corrects the encoded `ChatFolder.emoji` default so the database matches the schema).

The trigram GIN indexes on `Message`/`User` are also declared in
`prisma/schema.prisma` using Prisma extended-index attributes
(`ops: raw("gin_trgm_ops")`, `type: Gin`, explicit `map` names) so
`prisma migrate diff` reports no drift. Partial indexes (`Notification` JSONB
reminder and active `FileAsset` name) are not representable in the schema DSL
and remain migration-managed SQL; `db:verify` audits them by name and predicate.

Non-obvious indexes and why they exist:

| Index / extension | Query it supports | Rationale |
| --- | --- | --- |
| `Notification_dataJson_reminder_idx` (GIN, partial `WHERE "readAt" IS NULL`) | `"dataJson" ? 'reminderAt'` in the notifications feed and `/api/jobs/tick` reminder delivery | JSONB key-existence operator is not served by B-tree; partial predicate excludes already-read notifications |
| `Message_content_trgm_idx` (GIN `gin_trgm_ops`) | Message search (`contains` + `mode: "insensitive"` → `ILIKE '%term%'`) | Leading-wildcard `ILIKE` cannot use B-tree; trigram GIN accelerates substring matching. Persian substring search works without stemming/normalization |
| `User_username_trgm_idx`, `User_displayName_trgm_idx`, `User_email_trgm_idx` (GIN `gin_trgm_ops`) | User/contact/admin search with case-insensitive contains | Same leading-wildcard `ILIKE` problem |
| `FileAsset_name_trgm_idx` (GIN `gin_trgm_ops`, partial `WHERE "deletedAt" IS NULL`) | File name search in AI tools/admin/file lists | Substring search over active files only |
| `Message(conversationId, seq)` unique + `ConversationMember(userId, leftAt, archivedAt)`, `Conversation(lastMessageAt)`, `Notification(userId, readAt, createdAt)`, `Notification(userId, createdAt)`, `AIExecution(conversationId)` etc. | History cursor pagination, conversation list/unread counts, notifications, AI history | Composite B-tree indexes match filter/order paths. Redundant indexes whose columns were only a prefix of a primary key/unique constraint were removed |

`pg_trgm` is a standard PostgreSQL contrib extension. The migration verifies it
applies cleanly on PostgreSQL 17 (`CREATE EXTENSION IF NOT EXISTS pg_trgm`).
Any environment that disallows contrib extensions needs an explicit admin step
before applying the migration.

## 4. Migrations

- **Development:** `npm run db:up` (Docker Compose `postgres:17`), then
  `npm run db:migrate` (wraps `prisma migrate dev` with `DIRECT_URL` preferred
  over `DATABASE_URL`).
- **Production:** build once, run `npm run db:deploy` (`prisma migrate deploy`
  using `DIRECT_URL`/`DATABASE_URL`), then start the app. **Never use
  `prisma db push` as a production migration strategy**; the repository does not
  expose a `db:push` script.
- **Validation:** `npm run db:check` (connectivity + schema/migration health),
  `npm run db:verify` (strict table/column/type/migration/extension/index audit),
  `npm run db:inspect` (row counts, indexes, DB size). CI runs `prisma validate`,
  `migrate deploy`, `db:verify`, and `prisma migrate diff --exit-code` against a
  fresh PostgreSQL 17 service plus a shadow database.
- **Backup before destructive operational changes** (see
  `docs/database-backup-recovery.md`).

## 5. Legacy SQLite → PostgreSQL data migration (one-time)

The original SQLite file was migrated once, verified, and then removed from the
repository. The repeatable migration tool remains at
`scripts/migrate-sqlite-to-postgres.mjs` for historical/offline archives.

Safety properties:

1. Requires `--backup <verified-copy.db>` and compares its SHA-256 with the
   source SQLite file (optionally `--expect-sha256`). Refuses to write anything
   on mismatch or missing backup.
2. Runs SQLite `PRAGMA integrity_check` and `foreign_key_check`; validates the
   exact table/column set against Prisma DMMF; validates every row/column type
   (SQLite epoch-ms DateTime → timestamp, 0/1 booleans → boolean, JSON text →
   parsed object/array for `Json` columns) and rejects malformed records before
   writing.
3. Writes in foreign-key order, batches of PK upserts inside transactions, with
   checksummed retries for transient PostgreSQL errors. Safe to re-run after a
   failure (idempotent upserts).
4. Verifies counts, every row/column keyed by primary key, primary-key column
   order, unique indexes, foreign-key edges, JSON structure, timestamps,
   booleans, applied migrations, and required performance indexes. Writes a JSON
   report (with `--report`).

Measured run on the original repository `db/custom.db` (backup SHA-256
`a309dbbdae19aaf715507c50ecd23423e50459be3acf50f57404bd2521ea3623`):

- 33 application tables, 79 rows migrated; `integrity_check=ok`,
  `foreign_key_check` empty; all JSON columns parsed and validated.
- `79/79` rows matched across 33 tables; `34` primary keys, `17` unique
  indexes and `41` foreign keys verified; `6/6` performance indexes verified;
  migrations `20261225000000_postgres_baseline` and
  `20261225000001_postgres_query_indexes` applied.
- Re-running the migration produced the same verification result (idempotent).
- Final schema verification after adding the default-alignment migration
  (`20261225000002_fix_chat_folder_emoji_default`): `db:verify` reports 34
  tables (33 application tables + `_prisma_migrations`), 79 rows, 3 migrations,
  93 indexes, 41 foreign keys, and extensions `pg_trgm`, `plpgsql`; `prisma
  migrate diff --exit-code` reports no difference.

Usage on an archived SQLite copy:

```bash
node scripts/migrate-sqlite-to-postgres.mjs \
  --sqlite /path/to/custom.db \
  --backup /path/to/verified-copy.db \
  --expect-sha256 <hex> \
  --report /tmp/migration-report.json
```

`--dry-run` validates the source without writing; `--verify-only` compares an
already-migrated PostgreSQL database with the source.

## 6. Tests and isolated databases

- Vitest `tests/global-setup.ts` resets and migrates a dedicated PostgreSQL test
  database using `TEST_DATABASE_URL` (or `DATABASE_URL` with `_test` appended)
  before any worker runs. `tests/setup.ts` sets the same isolated URL for each
  worker.
- Playwright `tests/e2e/start-server.mjs` resets/migrates
  `E2E_DATABASE_URL` (or `DATABASE_URL` with `_e2e` appended) and starts the
  production server against it; `tests/e2e/helpers.ts` connects to the same
  database. Tests never use the development/production database.
- `tests/integration/database.test.ts` covers URL validation/fail-fast
  behavior, credential-free descriptions, pool parameter handling,
  `DIRECT_URL` precedence, singleton reuse across hot reload, PostgreSQL 17
  metadata, JSONB round-trips/`DbNull`/JSONB `?` queries, transaction rollback,
  concurrent seq allocation with the advisory lock, and case-insensitive search.

## 7. Measured query benchmarks

Measured on **2026-12-25** in the local Windows workspace using:
PostgreSQL **17.12** (x86_64-windows, local loopback), Prisma 6.19.3,
`scripts/benchmark-postgres.mjs`, and an isolated `nova_benchmark` database
created/migrated with `npm run db:deploy`. Raw report (not committed):
`postgres-benchmark.json` in the workspace temporary reports directory.

**Methodology.** The script refuses to run unless the database name contains
`benchmark`; it truncates all public tables, seeds deterministic synthetic rows,
runs `ANALYZE`, conducts 3 warmup + measured iterations per operation (wall
clock around Prisma), and runs a separate `EXPLAIN (ANALYZE, BUFFERS, FORMAT
JSON)` for each representative SQL statement. Plans are not included in the
wall-clock samples. This is a single local development machine, not a
production SLA measurement.

**Dataset:** 1,000 users, 5,000 sessions, 2,001 conversations, 4,002
memberships, 150,000 messages (300 per conversation across the primary user's
500 conversations), 200,000 notifications across 100 users, 400 AI
conversations, 40,000 AI messages.

| Operation | Samples | Median | p95 | Mean | Result rows |
| --- | ---: | ---: | ---: | ---: | --- |
| Auth: user by email | 30 | 2.095 ms | 2.783 ms | 2.142 ms | 1 |
| Auth: session by token hash | 30 | 1.156 ms | 3.600 ms | 1.288 ms | 1 |
| Conversation listing (top 50 with last message + unread) | 30 | 15.028 ms | 21.407 ms | 15.511 ms | 50 |
| Message cursor pagination (51 rows, page size 50) | 30 | 4.774 ms | 9.300 ms | 5.416 ms | 51 |
| Message write, sequential (core `sendMessage` transaction) | 50 | 49.937 ms | 65.373 ms | 51.124 ms | — |
| Unread message total across 500 conversations | 30 | 46.300 ms | 62.270 ms | 47.065 ms | 16,500 unread |
| Unread notifications feed + count (JSONB reminder exclusion) | 30 | 3.177 ms | 7.146 ms | 3.170 ms | 50 feed / 666 unread |
| Reminder-due JSONB query (`dataJson ? 'reminderAt'`) | 20 | 1.032 ms | 1.408 ms | 1.104 ms | 100 |
| Message search (`ILIKE` across user's 500 conversations) | 30 | 14.689 ms | 23.191 ms | 15.776 ms | 50 returned (100 matches) |
| AI history conversation list (latest-message lateral join) | 30 | 5.460 ms | 10.375 ms | 5.760 ms | 400 |
| AI history message page (40 messages) | 30 | 1.299 ms | 1.644 ms | 1.283 ms | 40 |
| **Concurrent writes** (10 workers × 10 writes) | 100 writes | wall **2,156 ms** = **46.4 ops/s** | write p95 **355.3 ms** | write mean **209.2 ms** | 100/100 succeeded, 100 distinct `seq`s |

**Representative `EXPLAIN (ANALYZE, BUFFERS)` findings (same run):**

| Query | Plan summary | Execution | Indexes observed |
| --- | --- | ---: | --- |
| Auth by email | Index Scan, 1 row | 0.013 ms | `User_email_key` |
| Session by token hash | Index Scan, 1 row | 0.013 ms | `Session_tokenHash_key` |
| Conversation listing | Limit; small `Conversation` table seq-scanned | 16.530 ms | `ConversationMember_userId_leftAt_archived_idx`, `Message_conversationId_seq_idx` |
| Message pagination | Limit, 51 rows | 0.042 ms | `Message_conversationId_seq_idx` |
| Write max-seq allocation lookup | Index scan/backward max | 0.117 ms | `Message_seq_key` |
| Unread message total | Aggregate over 500 conversations | 47.225 ms | `ConversationMember_userId_leftAt_archived_idx`, `Message_conversationId_seq_idx` |
| Notification unread count | Aggregate | 0.368 ms | `Notification_userId_readAt_createdAt_idx` |
| Reminder-due JSONB | Limit, seq scan on 200k rows | 0.264 ms | partial GIN `Notification_dataJson_reminder_idx` exists; planner chose seq scan at this dataset size |
| Message search | Limit, 50 returned | 1.960 ms | **`Message_content_trgm_idx`** (GIN trigram) |
| AI history list | Sort of 400 conversations + lateral latest message | 5.026 ms | `AIMessage_conversationId_createdAt_idx` |
| AI history messages | Limit, 40 rows | 0.025 ms | `AIMessage_conversationId_createdAt_idx` |

**Findings and follow-ups:**

- **AI history N+1 eliminated.** The first benchmark run measured the original
  Prisma nested `messages: { take: 1 }` query at **998.14 ms median** because it
  fetched all 40,000 `AIMessage` rows for the user's 400 conversations to pick
  one per conversation. `GET /api/ai/conversations` now uses a PostgreSQL
  `LATERAL` join on `AIMessage(conversationId, createdAt)`, bringing the
  measured median to **5.46 ms** on the same 400-conversation / 40,000-message
  dataset. Route behavior (newest-first ordering, latest-message selection,
  truncation, deleted/user isolation) is covered by `tests/integration/features.test.ts`.
- **Advisory-lock writes serialize by design.** Sequential writes measured
  ~50 ms per transaction end-to-end on this Windows machine and the 10-worker
  batch achieved 46.4 writes/s with all 100 rows and 100 distinct sequences.
  This is correct across concurrent requests/instances, but it is a deliberate
  throughput ceiling of the global `seq` allocation; a sequence/identity-based
  allocator is a documented scale follow-up.
- **Unread totals scale with conversation count.** Summing unread counts across
  500 conversations took ~46 ms; the conversation listing (top 50 with previews
  and per-row unread) took ~15 ms. Denormalizing unread counters is a future
  optimization if larger inboxes are required.
- **`pg_trgm` extension verified.** The trigram GIN index is actually selected
  for message search on PostgreSQL 17.12. The JSONB partial GIN index is created
  and verified by `db:verify`; on this benchmark's 200k-row Notification table
  the planner still preferred a sequential scan for the `LIMIT 100` reminder
  query, which is recorded honestly rather than claiming index use.

Benchmark coverage: auth/session lookup, conversation listings, message cursor
pagination, sequential writes, unread message/notification counts, JSONB
reminder query, case-insensitive message search, AI history listing/messages,
and concurrent writes. Re-run with:

```bash
DATABASE_URL=postgresql://.../nova_benchmark npm run db:deploy
BENCHMARK_DATABASE_URL=postgresql://.../nova_benchmark \
  node scripts/benchmark-postgres.mjs --out benchmark-report.json
```
