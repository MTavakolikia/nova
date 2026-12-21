# Nova — Deployment

Environments: **development** (SQLite, in-process adapters), **staging** (same shape as production; cheap hosting), **production** (PostgreSQL, Redis, S3, SMTP). Configuration is env-driven; `.env` is never committed.

## 1. Local development

```bash
npm install
cp .env.example .env           # set SERVER_ENCRYPTION_KEY (openssl rand -hex 32)
npm run db:push
npm run db:seed                # optional demo data
npm run dev                    # http://localhost:3000
```

Without SMTP configured, verification/reset links print to the dev server log — development only.

## 2. Production stack (recommended)

| Component | Requirement |
| --- | --- |
| Node.js | ≥ 20 (built with the included Dockerfile: Node 22 slim, non-root) |
| Database | PostgreSQL 15+ with TLS; least-privilege application user |
| Redis | 7+ for rate limits, WS fan-out, job coordination (multi-instance mandatory) |
| Object storage | S3-compatible bucket, private ACL, short-lived signed URLs |
| Email | SMTP provider or transactional email API |
| Reverse proxy | TLS termination, WebSocket upgrade support, `X-Forwarded-For` (nginx sample in `infrastructure/nginx/`) |
| Scheduler | Anything that can POST `/api/jobs/tick` with `Authorization: Bearer $CRON_SECRET` every minute |

## 3. Docker

```bash
# Build & run the full stack (app + postgres + redis + nginx)
docker compose up -d --build

# Run migrations
docker compose exec app npx prisma migrate deploy
```

`docker-compose.yml` provisions: `app` (non-root), `postgres:16` (volume, healthcheck), `redis:7` (no public port), `nginx` (TLS termination point; mount real certs for production). Secrets come from a `.env` file that is git-ignored.

## 4. VPS deployment (bare metal)

```bash
git clone <repo> && cd nova
npm ci
cp .env.example .env     # production values; NODE_ENV is set by npm start, do not export it manually
npm run build
npx prisma migrate deploy
npm start                # listens on 0.0.0.0:3000 (HTTP + WS)
```

Front it with nginx (sample config provided) for TLS, gzip, and WebSocket upgrades:

```
location / { proxy_pass http://127.0.0.1:3000; proxy_set_header Host $host; proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for; }
location /ws { proxy_pass http://127.0.0.1:3000; proxy_http_version 1.1; proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade"; }
```

## 5. Managed hosting

Any Node platform with **long-lived processes** (Railway, Render, Fly.io, a VPS with Dokku) works — WebSocket requires a non-serverless runtime. Managed PostgreSQL (Neon/Supabase/RDS) + managed Redis (Upstash/Redis Cloud) attach via env vars. Serverless platforms (Vercel-only) cannot host the WebSocket hub as-is; deploy the hub as a dedicated service (see `server.js` — it is a standalone entry point) and point the client at the same origin via proxy.

## 6. PostgreSQL migration path

The shipped schema targets SQLite for development (sandbox constraint — no root/PG available). To move to PostgreSQL:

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

5. `npx prisma migrate dev --name postgres` then `prisma migrate deploy` in production.

No other code changes are required — the query layer avoids SQLite-only constructs.

## 7. Redis adapters

The in-process implementations (`src/server/security/rate-limit.ts`, the WS hub's registry, the scheduler) expose Redis-shaped interfaces. For multi-instance production:

- Rate limiting: implement `consume/checkLimit/resetLimit` against Redis Lua token-bucket (interface in `rate-limit.ts`).
- WS fan-out: keep the local hub for socket delivery; add a Redis pub/sub channel that forwards `publishToUser/publishToMembers` across instances (hub API is instance-local by design).
- Jobs: move the scheduler tick to BullMQ workers sharing the same handlers.

## 8. Backups & disaster recovery

- PostgreSQL: `pg_dump`/`pgBackRest` nightly + WAL archiving; **encrypt backups at rest**; test restores quarterly.
- Object storage: enable versioning + replication.
- SQLite (dev/staging only): file snapshot is sufficient.
- Retention: AI conversations honor `UserAISettings.retentionDays`; expired verification tokens are cleaned by the scheduler tick; soft-deleted entities can be purged with a periodic maintenance job (documented in limitations).

## 9. Environment variables (production)

| Variable | Required | Notes |
| --- | --- | --- |
| `DATABASE_URL` | ✓ | `postgresql://user:pass@host:5432/nova?sslmode=require` |
| `SERVER_ENCRYPTION_KEY` | ✓ | 32+ bytes from a secrets manager |
| `APP_URL` | ✓ | Public HTTPS origin (used in emails, origin checks) |
| `REDIS_URL` | prod | Required when running >1 instance |
| `STORAGE_DRIVER` / S3 vars | prod | `s3` + endpoint/region/bucket/keys |
| `SMTP_HOST/PORT/USER/PASSWORD`, `EMAIL_FROM` | prod | Real email transport |
| `CRON_SECRET` | ✓ | Bearer secret for `/api/jobs/tick` |
| `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` / `GEMINI_API_KEY` / `OPENROUTER_API_KEY` | optional | Enable additional AI providers |
| `MALWARE_SCAN_URL` | prod recommended | External scanner endpoint |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | optional | Web push |

## 10. Health & monitoring

- `GET /api/health` — DB reachability + WS hub stats (safe for load balancers).
- Structured JSON logs on stdout → ship to your aggregator.
- `AuditLog` table — security event trail (query by `action`/`userId`).
- Core Web Vitals: client is code-split per route; measure in your RUM tool of choice.

## 11. CI/CD

`.github/workflows/ci.yml` runs on every push/PR: install → typecheck → lint → unit/integration/security tests (isolated SQLite test DB) → production build. Extend with Docker image publishing and environment promotion as needed.
