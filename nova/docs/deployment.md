# Nova — Deployment

PostgreSQL 17+ is the **only supported database** for Nova. SQLite and `file:`
URLs are rejected at startup by environment validation; there is no silent
fallback. Configuration is env-driven and `.env` is never committed.

See also:

- [`docs/postgresql-migration.md`](postgresql-migration.md) — schema, indexes,
  connection pool, fail-fast behavior, legacy SQLite data migration record,
  and measured query benchmarks.
- [`docs/database-backup-recovery.md`](database-backup-recovery.md) — backup,
  restore, verification, encryption, retention and off-site procedures.

## 1. Local development

```bash
npm install
cp .env.example .env
# edit .env: set a strong SERVER_ENCRYPTION_KEY, CRON_SECRET and PostgreSQL
# credentials (POSTGRES_PASSWORD + matching DATABASE_URL; URL-safe password or
# percent-encode reserved characters).

npm run db:up        # docker compose up -d postgres (official postgres:17)
npm run db:migrate   # prisma migrate dev (uses DIRECT_URL when set)
npm run db:seed      # optional demo data
npm run dev          # http://localhost:3000 (HTTP + WS on one port)
```

Equivalent direct workflow from the project brief:

```bash
docker compose up -d postgres
npx prisma migrate dev
npm run dev
```

The compose `postgres` service uses the official `postgres:17` image, a named
volume (`postgres-data`), a `pg_isready` healthcheck, credentials from `.env`,
`restart: unless-stopped`, and the isolated `nova-net` bridge network. Its host
port is bound to loopback only (`127.0.0.1:${POSTGRES_PORT:-5432}:5432`) so it is
not publicly reachable; remove the `ports` block entirely if only containers
need database access.

No Docker daemon? Run any local PostgreSQL 17+ server (or a portable PostgreSQL
distribution) with a role that can create databases, then set `DATABASE_URL` in
`.env`:

```env
DATABASE_URL="postgresql://nova:YOUR_PASSWORD@127.0.0.1:5432/nova?schema=public"
```

Useful local commands:

| Command | Purpose |
| --- | --- |
| `npm run db:up` / `npm run db:down` | Start/stop the compose PostgreSQL service |
| `npm run db:migrate` | Development migration (`prisma migrate dev`) |
| `npm run db:deploy` | Production migration (`prisma migrate deploy`) |
| `npm run db:check` | Connectivity + applied migration check |
| `npm run db:verify` | Strict schema/type/index/FK/migration audit |
| `npm run db:inspect` | Row counts, indexes, extensions, database size |
| `npm run db:seed` | Idempotent demo data |
| `npm run db:backup` | Verified/encrypted `pg_dump` backup (see backup doc) |
| `npm run db:restore` | Checksum-verified restore into an explicit target |

Database URLs are validated at startup (`server.js`, `src/lib/env.ts`,
`server/runtime-config.mjs`). Invalid URLs, SQLite/file URLs, or unreachable
PostgreSQL fail fast with a credential-free error. Never use `prisma db push` as
a production migration strategy; the repository does not expose a `db:push`
script.

Without SMTP configured, verification/reset links print to the dev server log
(development only). In production the email transport refuses to fake delivery
and requires `SMTP_HOST` (sent through nodemailer).

Production env validation (`src/lib/env.ts`) fails fast on a weak/default
`SERVER_ENCRYPTION_KEY`, missing `SUPER_ADMIN_*` bootstrap credentials or a
placeholder super admin password, a missing or weak `CRON_SECRET`, invalid
PostgreSQL URLs, or incomplete S3 configuration.

## 2. Production stack

| Component | Requirement |
| --- | --- |
| Node.js | ≥ 20 (the included Dockerfile builds on Node 22 slim, non-root) |
| Database | **PostgreSQL 17+** (managed or self-hosted). Set `DATABASE_URL`; set `DIRECT_URL` when `DATABASE_URL` points at a pooler |
| Email | SMTP server via nodemailer (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `EMAIL_FROM`) |
| Object storage | Local disk volume (`STORAGE_DRIVER=local`) or any S3-compatible bucket (`STORAGE_DRIVER=s3`, path-style SigV4) |
| Reverse proxy | TLS termination, WebSocket upgrade support; overwrite `X-Forwarded-For` with `$remote_addr` (sample in `infrastructure/nginx/`) |
| Scheduler | `server.js` runs `/api/jobs/tick` in-process every minute when `CRON_SECRET` is set; any external scheduler may call the endpoint instead (`ENABLE_INTERNAL_SCHEDULER=false` disables the internal loop) |
| Redis | **Not wired** in this codebase — rate limits, presence and job state are in-process, so run a single app instance unless you add Redis adapters (section 7) |

## 3. Docker

```bash
cp .env.example .env           # set POSTGRES_PASSWORD + matching DATABASE_URL,
                               # SERVER_ENCRYPTION_KEY, CRON_SECRET, APP_URL, SMTP_* etc.
docker compose up -d --build
```

`docker-compose.yml` provisions:

- `postgres` — official `postgres:17` image, `postgres-data` named volume,
  healthcheck, restart policy, loopback-only published port, `nova-net` network
  (see section 1).
- `app` — production image; waits for `postgres` to be healthy, then runs
  `npx prisma migrate deploy` and `node server.js`. `DATABASE_URL` and
  `DIRECT_URL` are overridden to the container-internal `postgres:5432` address
  using the same `POSTGRES_*` credentials; uploads live in the `nova-data`
  volume at `/app/data/uploads`; `TRUST_PROXY=true` because it sits behind
  nginx.
- `nginx` — same-origin reverse proxy on port 80 (mount certificates and enable
  the TLS block in `infrastructure/nginx/nginx.conf` for HTTPS).

The image runs as the non-root `nova` user and exposes a `/api/health`
healthcheck. The internal scheduler is active because production requires
`CRON_SECRET`. No Redis container is started because the app does not consume
`REDIS_URL`. PostgreSQL backup/restore tooling runs on a host with PostgreSQL 17
client tools (`pg_dump`/`pg_restore`/`psql`) or via `docker compose exec`; see
`docs/database-backup-recovery.md`.

## 4. VPS deployment (bare metal)

Provision PostgreSQL 17+ first (managed or local), create the database/role, and
set `DATABASE_URL` (plus `DIRECT_URL` if using a pooler).

```bash
git clone <repo> && cd <repo>/nova
npm ci
cp .env.example .env     # production values; NODE_ENV is set by npm start
npm run db:deploy        # prisma migrate deploy (never db push)
npm run build
npm start                # listens on 0.0.0.0:3000 (HTTP + WS)
```

Optionally verify the schema and take a verified backup before starting:

```bash
npm run db:verify
npm run db:backup -- --verify --label predeploy
```

Front it with nginx (sample config provided) for TLS, gzip, and WebSocket
upgrades:

```nginx
location / {
  proxy_pass http://127.0.0.1:3000;
  proxy_http_version 1.1;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $remote_addr;
  proxy_set_header X-Forwarded-Proto $scheme;
}
location /ws {
  proxy_pass http://127.0.0.1:3000;
  proxy_http_version 1.1;
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection "upgrade";
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $remote_addr;
}
```

Set `TRUST_PROXY=true` only when a trusted proxy overwrites forwarding headers
(as above). Without it, `clientIp()` uses the peer address stamped by `server.js`
and ignores spoofable forwarding headers.

## 5. Managed hosting

Any Node platform with **long-lived processes** and a **persistent disk** works
(Railway, Render, Fly.io, a VPS with Dokku). WebSocket requires a non-serverless
runtime. Use a managed **PostgreSQL 17+** service (Neon/Supabase/RDS/Cloud SQL),
set `DATABASE_URL` and optional `DIRECT_URL`, and run `npm run db:deploy` as the
release command before starting the app. Managed Redis requires implementing the
adapters in section 7. Serverless platforms (Vercel-only) cannot host the
WebSocket hub as-is; deploy `server.js` as a dedicated service and proxy the
frontend to it on the same origin.

## 6. Database operations

- **Migrations:** development uses `npm run db:migrate`; production/staging use
  `npm run db:deploy` (`prisma migrate deploy` with `DIRECT_URL` preferred over
  `DATABASE_URL`). Migrations are committed under `prisma/migrations/` with
  `migration_lock.toml` pinned to `postgresql`. CI runs `prisma validate`,
  `migrate deploy`, `db:verify`, and `prisma migrate diff --exit-code` against a
  fresh PostgreSQL 17 service and a shadow database.
- **Schema/indexes:** `prisma/schema.prisma` targets PostgreSQL with native
  `jsonb` columns and query-driven indexes. `pg_trgm` (standard contrib) backs
  case-insensitive substring search. See `docs/postgresql-migration.md`.
- **Backup and recovery:** follow `docs/database-backup-recovery.md`. Backups
  are only counted as verified after a successful temporary restore test
  (`npm run db:backup -- --verify`, encrypted with `BACKUP_ENCRYPTION_KEY` for
  off-site storage).
- **Connection budget:** one `PrismaClient` per Node process, default pool 10
  connections, bounded by `DB_CONNECTION_LIMIT`, `DB_POOL_TIMEOUT_SECONDS`, and
  `DB_CONNECT_TIMEOUT_SECONDS`. Size the database connection limit against the
  number of app processes; use `DIRECT_URL` for migrations when fronted by a
  pooler. PgBouncer was not deployed or verified in this workspace; if added,
  verify transaction-mode compatibility and never route migrations through a
  transaction pooler.
- **Legacy SQLite migration:** the original SQLite data was migrated once,
  verified, and the original file removed. The repeatable one-time tool and
  verified results are documented in `docs/postgresql-migration.md` §5.

## 7. Redis adapters (not implemented)

The in-process implementations (`src/server/security/rate-limit.ts`, the WS hub
registry, the in-process scheduler) use local memory; `REDIS_URL` is reserved
and not consumed. Multi-instance production requires implementing:

- **Rate limiting:** replace `consume/checkLimit/resetLimit` in `rate-limit.ts`
  with a Redis Lua token bucket.
- **WS fan-out:** keep the local hub for socket delivery; add Redis pub/sub
  forwarding for `publishToUser`/`publishToMembers`.
- **Jobs:** keep `/api/jobs/tick` idempotent (claims are atomic DB updates) and
  run a single scheduler or move handlers to BullMQ workers.

Until then, run exactly one app replica (PostgreSQL itself supports multiple
instances for database correctness — message `seq` allocation uses a
transaction-scoped advisory lock — but presence sockets and rate limits are
per-process).

## 8. Object storage (S3)

Set `STORAGE_DRIVER=s3` plus `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`,
`S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`. The built-in driver signs requests
with AWS Signature Version 4 (path-style URLs, 30 s timeout) for
put/get/head/delete and is used only through the authenticated `/api/files/:id`
download endpoint, so objects stay private. Keep the bucket private; do not
configure public access. Missing S3 variables fail env validation at startup.

## 9. Backups & disaster recovery

- **PostgreSQL:** use `npm run db:backup -- --verify` (custom-format `pg_dump`
  with SHA-256 manifest, optional AES-256-GCM encryption via
  `BACKUP_ENCRYPTION_KEY`, retention pruning) and restore with
  `npm run db:restore` into a fresh database before promotion. For production
  RPO/PITR beyond snapshots, use managed PostgreSQL automated backups/PITR or
  `pgBackRest`/`pgBackWal` with WAL archiving to encrypted off-site storage.
- **Object storage / uploads:** enable versioning + replication on S3, or back
  up the `/app/data/uploads` volume.
- **Retention:** AI conversations honor `UserAISettings.retentionDays`; the
  scheduler tick purges expired AI history, publishes due scheduled
  messages/reminders, and deletes expired verification tokens. Soft-deleted
  entities can be purged by a periodic maintenance job.
- **Only count a backup as verified after a successful restore test.** See
  `docs/database-backup-recovery.md` for exact commands and the scheduled
  verification checklist.

## 10. Environment variables (production)

| Variable | Required | Notes |
| --- | --- | --- |
| `DATABASE_URL` | yes | PostgreSQL URL `postgresql://user:pass@host:5432/db?schema=public` for the runtime connection pool. `file:`/SQLite URLs are rejected |
| `DIRECT_URL` | optional | Direct, non-pooled PostgreSQL URL used by Prisma Migrate and backup/restore; falls back to `DATABASE_URL` when blank |
| `DB_CONNECTION_LIMIT` / `DB_POOL_TIMEOUT_SECONDS` / `DB_CONNECT_TIMEOUT_SECONDS` | no | Bounded Prisma pool/timeouts (defaults 10 / 10 s / 5 s; bounds 1-100, 1-120, 1-60) |
| `SERVER_ENCRYPTION_KEY` | yes | 32+ byte random secret from a secrets manager; weak/default values rejected in production |
| `APP_URL` | yes | Public HTTPS origin (used in emails, origin checks) |
| `CRON_SECRET` | yes | 16+ char random secret for `/api/jobs/tick`; also enables the internal scheduler |
| `SUPER_ADMIN_EMAIL` / `SUPER_ADMIN_USERNAME` / `SUPER_ADMIN_PASSWORD` | yes | Bootstrap/promote the super admin on startup. Password must be 12-128 chars and not a placeholder; changing it revokes existing sessions. `SUPER_ADMIN_NAME` is optional. |
| `ENABLE_INTERNAL_SCHEDULER` | no | Set `"false"` to use only an external scheduler |
| `SCHEDULER_INTERVAL_MS` | no | Internal tick interval in ms (default 60000; min 10000) |
| `TRUST_PROXY` | behind proxy | `"true"` only when a trusted proxy overwrites `X-Forwarded-For` |
| `TRUSTED_ORIGINS` | no | Extra comma-separated allowed browser origins for CSRF checks |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASSWORD` / `EMAIL_FROM` | for email delivery | Real SMTP via nodemailer; production refuses fake delivery without `SMTP_HOST` |
| `STORAGE_DRIVER` | no | `local` (default) or `s3` |
| `STORAGE_LOCAL_DIR` | no | Local upload directory (default `./data/uploads`; container `/app/data/uploads`) |
| `S3_ENDPOINT` / `S3_REGION` / `S3_BUCKET` / `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` | with `STORAGE_DRIVER=s3` | Complete S3-compatible config; validated at startup |
| `MALWARE_SCAN_URL` | recommended | External scanner endpoint (`POST` binary; returns `{ "infected": boolean }`) |
| `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` / `GEMINI_API_KEY` / `OPENROUTER_API_KEY` | optional | Enable additional AI providers; keys stay server-side |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | optional | Reserved for future Web Push delivery |
| `BACKUP_ENCRYPTION_KEY` | recommended for off-site backups | ≥ 16 char high-entropy passphrase for AES-256-GCM backup encryption (see backup doc) |
| `BACKUP_RETENTION_DAYS` | no | Backup retention window in days (default 14) |
| `REDIS_URL` | not consumed | Reserved for the unimplemented Redis adapters (section 7) |

Docker Compose additionally uses `POSTGRES_USER`, `POSTGRES_PASSWORD`,
`POSTGRES_DB`, and `POSTGRES_PORT` (see `.env.example`).

## 11. Health & monitoring

- `GET /api/health` — DB reachability + WS hub stats (safe for load balancers/LB health checks).
- `GET /api/health/live` — process liveness; never touches dependencies; safe for orchestrator liveness probes.
- `GET /api/health/ready` — database readiness; returns `503` (`not_ready`) when the DB is unreachable; safe for readiness gates. All health responses set `cache-control: no-store`.
- Structured JSON logs on stdout with `x-request-id` correlation IDs — ship to your aggregator. Connection strings/credentials are never logged.
- `AuditLog` table — security event trail (query by `action`/`userId`).
- Graceful shutdown closes WebSocket clients, stops accepting connections, drains within a timeout, and disconnects Prisma (`$disconnect()`) on `SIGTERM`/`SIGINT`.

## 12. CI/CD

`.github/workflows/ci.yml` runs on every push/PR with a PostgreSQL 17 service
container:

- **quality** — install → Prisma generate → schema/migration validation
  (`prisma validate`, fresh `migrate deploy`, `db:verify`, `migrate diff
  --exit-code` with a shadow database) → strict typecheck → lint →
  unit/integration/security tests against an isolated PostgreSQL test database
  → production build.
- **e2e** — production build with Playwright Chromium
  (`PLAYWRIGHT_CHANNEL=chromium`) and the full E2E suite against an isolated
  PostgreSQL E2E database reset/migrated by `tests/e2e/start-server.mjs`.
- **lighthouse** — production build and Lighthouse CI against the public landing
  page at `http://localhost:3100/` with the budgets in `nova/lighthouserc.json`
  (Performance ≥ 0.90, Accessibility ≥ 0.95, Best Practices ≥ 0.95, SEO ≥ 0.90).
- **audit** — production dependency audit (fails on critical; prints high
  advisories for triage).
- **docker** — container image build on `main`.

Extend with Docker image publishing, staging deployment, and environment
promotion as needed.
