# Nova — Deployment

Environments: **development** (SQLite, local storage), **staging** (same shape as production; cheap hosting), **production** (recommended: PostgreSQL, S3/SMTP, reverse proxy; the shipped schema defaults to SQLite so single-node production on SQLite is also supported). Configuration is env-driven; `.env` is never committed.

## 1. Local development

```bash
npm install
cp .env.example .env           # set SERVER_ENCRYPTION_KEY (openssl rand -hex 32) and CRON_SECRET
npm run db:push
npm run db:seed                # optional demo data
npm run dev                    # http://localhost:3000
```

Without SMTP configured, verification/reset links print to the dev server log — development only. In production the email transport refuses to fake delivery and requires `SMTP_HOST` (sent through nodemailer).

Production env validation (`src/lib/env.ts`) fails fast on a weak/default `SERVER_ENCRYPTION_KEY`, missing `SUPER_ADMIN_*` bootstrap credentials or a placeholder super admin password, a missing or weak `CRON_SECRET`, or incomplete S3 configuration.

## 2. Production stack

| Component | Requirement |
| --- | --- |
| Node.js | ≥ 20 (the included Dockerfile builds on Node 22 slim, non-root) |
| Database | SQLite file on persistent storage (default schema) or PostgreSQL 15+ after the documented schema migration |
| Email | SMTP server via nodemailer (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `EMAIL_FROM`) |
| Object storage | Local disk volume (`STORAGE_DRIVER=local`) or any S3-compatible bucket (`STORAGE_DRIVER=s3`, path-style SigV4) |
| Reverse proxy | TLS termination, WebSocket upgrade support; overwrite `X-Forwarded-For` with `$remote_addr` (sample in `infrastructure/nginx/`) |
| Scheduler | `server.js` runs `/api/jobs/tick` in-process every minute when `CRON_SECRET` is set; any external scheduler may call the endpoint instead (`ENABLE_INTERNAL_SCHEDULER=false` disables the internal loop) |
| Redis | **Not wired** in this codebase — rate limits, presence and job state are in-process, so run a single instance unless you add Redis adapters (section 7) |

## 3. Docker

```bash
cp .env.example .env           # set SERVER_ENCRYPTION_KEY, CRON_SECRET, APP_URL, SMTP_* etc.
docker compose up -d --build
```

`docker-compose.yml` provisions:

- `app` — production image; on start runs `npx prisma migrate deploy` then `node server.js`. Uses the fixed container DB path `DATABASE_URL=file:/app/data/nova.db` on the persistent `nova-data` volume (uploads go to `/app/data/uploads`), with `TRUST_PROXY=true` because it sits behind nginx.
- `nginx` — same-origin reverse proxy on port 80 (mount certificates and enable the TLS block in `infrastructure/nginx/nginx.conf` for HTTPS).

The image runs as the non-root `nova` user and exposes a `/api/health` healthcheck. The internal scheduler is active because production requires `CRON_SECRET`. No PostgreSQL or Redis containers are started because the shipped Prisma schema targets SQLite and the app does not consume `REDIS_URL`.

## 4. VPS deployment (bare metal)

```bash
git clone <repo> && cd <repo>/nova
npm ci
cp .env.example .env     # production values; NODE_ENV is set by npm start
npm run build
npm run db:deploy        # prisma migrate deploy (or db:push for a fresh SQLite file)
npm start                # listens on 0.0.0.0:3000 (HTTP + WS)
```

Front it with nginx (sample config provided) for TLS, gzip, and WebSocket upgrades:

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

Set `TRUST_PROXY=true` only when a trusted proxy overwrites forwarding headers (as above). Without it, `clientIp()` uses the peer address stamped by `server.js` and ignores spoofable forwarding headers.

## 5. Managed hosting

Any Node platform with **long-lived processes** and a **persistent disk** works (Railway, Render, Fly.io, a VPS with Dokku). WebSocket requires a non-serverless runtime. Managed PostgreSQL (Neon/Supabase/RDS) requires the schema migration in section 6; managed Redis requires implementing the adapters in section 7. Serverless platforms (Vercel-only) cannot host the WebSocket hub as-is; deploy `server.js` as a dedicated service and proxy the frontend to it on the same origin.

## 6. PostgreSQL migration path

The shipped schema targets SQLite for development and single-node deployments. To move to PostgreSQL:

1. Change the datasource in `prisma/schema.prisma`:

```prisma
datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}
```

2. Convert JSON columns from `String` to `Json` (privacyJson, notifJson, prefsJson, settingsJson, entitiesJson, payloadJson, keysJson, dataJson, metaJson, toolJson, argsJson, resultJson, limitsJson, recoveryJson) — all accesses already go through zod-validated helpers, so no call-site changes are required.

3. Switch message ordering to a real sequence (optional): replace the transaction-allocated `seq` with `@default(autoincrement())` under PostgreSQL.

4. Replace the LIKE-based search in `src/server/services/messages.ts` with a `tsvector`/GIN column for richer full-text search (PostgreSQL-specific; the function signature stays the same).

5. `npx prisma migrate dev --name postgres` then `prisma migrate deploy` in production, and set `DATABASE_URL=postgresql://...` in the environment.

No other code changes are required — the query layer avoids SQLite-only constructs.

## 7. Redis adapters (not implemented)

The in-process implementations (`src/server/security/rate-limit.ts`, the WS hub registry, the in-process scheduler) use local memory; `REDIS_URL` is reserved and not consumed. Multi-instance production requires implementing:

- **Rate limiting:** replace `consume/checkLimit/resetLimit` in `rate-limit.ts` with a Redis Lua token bucket.
- **WS fan-out:** keep the local hub for socket delivery; add Redis pub/sub forwarding for `publishToUser`/`publishToMembers`.
- **Jobs:** keep `/api/jobs/tick` idempotent (claims are atomic DB updates) and run a single scheduler or move handlers to BullMQ workers.

Until then, run exactly one app replica.

## 8. Object storage (S3)

Set `STORAGE_DRIVER=s3` plus `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`. The built-in driver signs requests with AWS Signature Version 4 (path-style URLs, 30 s timeout) for put/get/head/delete and is used only through the authenticated `/api/files/:id` download endpoint, so objects stay private. Keep the bucket private; do not configure public access. Missing S3 variables fail env validation at startup.

## 9. Backups & disaster recovery

- **SQLite:** snapshot `db/custom.db` (or the `/app/data/nova.db` volume) while writes are paused, or use `sqlite3 .backup`; store encrypted off-site and test restores.
- **PostgreSQL:** `pg_dump`/`pgBackRest` nightly + WAL archiving; **encrypt backups at rest**; test restores quarterly.
- **Object storage / uploads:** enable versioning + replication on S3, or back up the `/app/data/uploads` volume.
- **Retention:** AI conversations honor `UserAISettings.retentionDays`; the scheduler tick purges expired AI history, publishes due scheduled messages/reminders, and deletes expired verification tokens. Soft-deleted entities can be purged by a periodic maintenance job.

## 10. Environment variables (production)

| Variable | Required | Notes |
| --- | --- | --- |
| `DATABASE_URL` | yes | SQLite `file:/app/data/nova.db` (container) or `file:../../db/custom.db` (local); PostgreSQL URL after section 6 migration |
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
| `REDIS_URL` | not consumed | Reserved for the unimplemented Redis adapters (section 7) |

## 11. Health & monitoring

- `GET /api/health` — DB reachability + WS hub stats (safe for load balancers/LB health checks).
- `GET /api/health/live` — process liveness; never touches dependencies; safe for orchestrator liveness probes.
- `GET /api/health/ready` — database readiness; returns `503` (`not_ready`) when the DB is unreachable; safe for readiness gates. All health responses set `cache-control: no-store`.
- Structured JSON logs on stdout with `x-request-id` correlation IDs — ship to your aggregator.
- `AuditLog` table — security event trail (query by `action`/`userId`).
- Graceful shutdown closes WebSocket clients, stops accepting connections, drains within a timeout, and disconnects Prisma on `SIGTERM`/`SIGINT`.

## 12. CI/CD

`.github/workflows/ci.yml` runs on every push/PR:

- **quality** — install → Prisma generate → schema/migration validation (`prisma validate`, fresh `migrate deploy`, `migrate diff --exit-code`) → strict typecheck → lint → unit/integration/security tests (isolated SQLite test DB) → production build.
- **e2e** — production build with Playwright Chromium (`PLAYWRIGHT_CHANNEL=chromium`) and the full E2E suite on an isolated port/database.
- **lighthouse** — production build and Lighthouse CI against the public landing page at `http://localhost:3100/` with the budgets in `nova/lighthouserc.json` (Performance ≥ 0.90, Accessibility ≥ 0.95, Best Practices ≥ 0.95, SEO ≥ 0.90).
- **audit** — production dependency audit (fails on critical; prints high advisories for triage).
- **docker** — container image build on `main`.

Extend with Docker image publishing, staging deployment, and environment promotion as needed.
