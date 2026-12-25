# Nova — Implementation Status

**Verification date:** 2026-12-25 (local Windows workspace).
This document records what is implemented, what was actually verified, and what
is intentionally not implemented. Update it when measurements or status change.

## 1. Verification results

| Check | Command | Result |
| --- | --- | --- |
| TypeScript (strict) | `npm run typecheck` | Pass — 0 errors |
| ESLint | `npm run lint` | Pass — 0 errors, 29 warnings (mostly pre-existing React hook warnings in settings/AI panels and unused server/test vars) |
| Unit + integration + security | `npm test` | Pass — 10 files, 103 tests on an isolated PostgreSQL test database |
| Production build | `npm run build` | Pass — includes `/`, `/login`, `/app`, `/api/folders`, `/api/messages/bulk`, `/api/health/live`, `/api/health/ready`, `/robots.txt`, `/sitemap.xml` |
| End-to-end (Playwright, production build) | `npm run test:e2e` | Pass — 10 specs, 47 tests in 54.6s (Chrome, isolated PostgreSQL E2E database reset/migrated before startup) |
| Prisma schema/migrations | `npx prisma validate`, `npm run db:deploy`, `npx prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma --exit-code` | Pass — 3 PostgreSQL migrations apply; diff reports `No difference detected` (exit code 0) |
| PostgreSQL schema/data verification | `npm run db:verify` | Pass — 34 tables (33 application tables + `_prisma_migrations`), 79 rows, 3 migrations, 93 indexes, 41 foreign keys, extensions `pg_trgm` and `plpgsql` |
| Legacy SQLite → PostgreSQL data migration | `node scripts/migrate-sqlite-to-postgres.mjs ...` | Pass — 79/79 rows across 33 tables, 34 primary keys, 17 unique indexes, 41 foreign keys and 6/6 performance indexes verified; idempotent rerun passed; source `db/custom.db` removed after backup/restore verification |
| PostgreSQL backup/restore | `npm run db:backup -- --verify` and `npm run db:restore -- ...` | Pass — plain and AES-256-GCM encrypted backups restore-tested into temporary databases with manifest `restoreVerified=true` and matching row counts; final verified backup retained outside the repository |
| PostgreSQL benchmarks | `node scripts/benchmark-postgres.mjs` | Measured on local PostgreSQL 17.12 — auth ~2.1 ms, listing ~15.0 ms, pagination ~4.8 ms, search ~14.7 ms, AI history list ~5.5 ms, concurrent writes 46.4 ops/s (100/100 distinct seqs); full methodology/plans in `docs/postgresql-migration.md` §7 (not a production SLA) |
| Dependency audit | `npm audit --omit=dev --audit-level=high` | 4 high advisories remain, all transitive via Prisma 6 CLI/config (`deepmerge-ts`, `effect`); nodemailer upgraded to 11.1.0 and verified via E2E SMTP flows |
| Lighthouse CI (local, 3 runs on `/` at port 3100) | `npx @lhci/cli@0.18.0 autorun` | All assertions pass — Performance 97, Accessibility 100, Best Practices 96, SEO 100; LCP 2.56s median, CLS 0.000, TBT 22–28ms |
| CI workflow on GitHub Actions | `.github/workflows/ci.yml` | Configured with PostgreSQL 17 service (`quality`, `e2e`, `lighthouse`, `audit`, `docker`); not yet executed on GitHub from this local workspace, and Docker was unavailable locally |

> LCP target in the brief is < 2.5s. The measured Lighthouse mobile-emulated median is ~2.56s (performance score 97), so the score targets are met but the LCP target is narrowly missed and is tracked as a follow-up rather than claimed as met.

## 2. Feature status

| Area | Status | Notes |
| --- | --- | --- |
| Premium workspace shell / tokens / themes | Implemented | Three-panel layout, mobile chat switching, skip link, light/dark/system themes, CSS tokens |
| Landing page | Implemented | Truthful bilingual EN/FA copy, embedded login, product preview, theme/locale toggles, no fabricated claims |
| Auth UI | Implemented | Single visible `h1`, accessible fields/errors, safe `next` redirect validation, Persian/RTL support |
| Messaging UX | Implemented | Optimistic send with retry/dismiss rollback, day grouping, reply/edit/pin/react/forward/delete, typing indicator, draft persistence |
| History pagination | Implemented | Cursor pagination (`before=<oldestSeq>`, 50/page), load older with scroll anchor, per-conversation scroll restoration |
| Folders / pin / archive / mute | Implemented | Folder CRUD (max 20, owner-only), assign folder via member settings, pinned-first sorting, archive toggle |
| Multi-select bulk actions | Implemented | Bulk delete (partial failures) and forward (bounded batches/targets), server-side per-item authorization |
| Media uploads | Implemented | XHR progress, cancel via AbortController, retry UI, extension + magic-byte validation, extension-derived MIME |
| Media viewing | Implemented | Image lightbox with zoom/download; audio controls; document download links |
| Contextual AI actions | Implemented | Message/composer quick actions, explicit consent, preview result, user-driven Replace/Append/Copy, never implicit send |
| AI assistant panel / streaming | Implemented (existing) | Provider adapters, consent, quotas, tool authorization, retention |
| Realtime engine | Implemented (existing) | WebSocket auth, rooms with membership check, presence/typing/receipts, reconnect backoff, graceful `closeAll` on shutdown |
| Backend reliability | Implemented | Correlation IDs, structured HTTP logs, health/live/ready endpoints, scheduler error handling, graceful shutdown, transactions for message sequencing |
| Super admin | Implemented (existing) | Env bootstrap, `SUPER_ADMIN` server authorization, admin UI/API, audit log, session/WS revocation, last-admin protection |
| Migration validation in CI | Implemented | `migrate deploy` + `migrate diff --exit-code`, lockfile added |
| SEO metadata | Implemented | Root Open Graph/Twitter, `metadataBase`, `robots.ts`, `sitemap.ts`, `/app` noindex |
| CI pipeline | Implemented (configured) | Install, prisma validation/migrations, typecheck, lint, tests, build, E2E, Lighthouse CI, audit, Docker build |
| Message virtualization | Not implemented | Loaded window is bounded (~50/page); full DOM rendering remains, documented limitation |
| Visual regression tests | Not implemented | No screenshot baseline suite yet (roadmap "Next") |
| Database-backed load/performance benchmarks | Implemented (measured locally) | `scripts/benchmark-postgres.mjs` covered auth/listing/pagination/writes/unread/search/JSONB/AI history/concurrent writes with EXPLAIN; results in `docs/postgresql-migration.md` §7 |
| Web Push delivery | Not implemented | Schema reserved only |
| Redis scale-out adapters | Not implemented | In-process rate limits/WS hub/scheduler; single replica documented |
| OAuth sign-in | Not implemented | Email/password + TOTP 2FA + sessions implemented |
| Voice/video calls | Not implemented | Calls view states unavailable |
| End-to-end encryption (E2EE) | Not implemented and not claimed | Server can read content; UI/docs state this explicitly |
| Malware scanner | Boundary only | Structural/magic-byte checks; `MALWARE_SCAN_URL` integration requires external scanner |
| PostgreSQL 17+ database | Implemented (verified) | PostgreSQL-only runtime, native JSONB, query-driven indexes, Prisma migrations, legacy SQLite migration, backup/restore, tests/E2E/CI configured against isolated PostgreSQL databases |
| Prisma 7 upgrade | Not implemented | Transitive Prisma 6 CLI/config advisories remain; tracked in roadmap |

## 3. Test coverage summary

- **Unit (5 files, 25 tests):** i18n parity, navigation `safeNextPath`
  open-redirect cases, password hashing, rate limiting, storage helpers.
- **Integration (3 files, 28 tests):** messaging services (10), feature routes
  (6: folder CRUD/ownership/limit, bulk delete/forward authorization and caps,
  health/live/ready responses, upload MIME derived from extension, AI history
  listing), and PostgreSQL database reliability (12: URL validation/fail-fast,
  pool/timeouts, `DIRECT_URL`, singleton/hot reload, PG 17 metadata, JSONB
  round-trip/`Prisma.DbNull`/JSONB `?`, transaction rollback, advisory-lock
  concurrent `seq`, case-insensitive search).
- **Security (2 files, 50 tests):** IDOR/BOLA, cross-user search leakage,
  privilege escalation, CSRF/content-type enforcement, brute-force limits,
  session revocation, admin authorization/audit, field encryption at rest, file
  authorization, AI tool authorization.
- **E2E (10 specs, 47 tests):** auth/2FA/password reset, messaging lifecycle,
  realtime, invites, settings, AI streaming/consent, super admin, i18n/RTL,
  mobile layout, and the new landing/folders/bulk/lightbox/contextual-AI spec.

## 4. Build, performance, and CI notes

- Production build succeeds; it emits two non-fatal Turbopack tracing warnings
  for dynamic filesystem resolution in `src/server/storage/index.ts`. Build
  modifies generated files (`next-env.d.ts`, `tsconfig.tsbuildinfo`) which are
  restored before committing changes.
- Local Lighthouse CI run (3 runs, default mobile emulation, Chrome, server on
  `http://localhost:3100/`): Performance **97**, Accessibility **100**, Best
  Practices **96**, SEO **100**; LCP median **2.56s**, CLS **0.000**, TBT
  **22–28ms**. Scores exceed the configured budgets (90/95/95/90), while the
  < 2.5s LCP target is narrowly missed. INP was not measured in this lab run;
  TBT is the lab proxy. The local `@lhci/cli@0.18.0` run warned that the local
  Node 22.17 is below its declared `>=22.19` engine requirement; CI uses the
  latest Node 22.x. `lighthouserc.json` stores reports on the filesystem to
  avoid an external upload dependency.
- CI E2E job installs Playwright Chromium (`PLAYWRIGHT_CHANNEL=chromium`);
  local runs continue to use installed Google Chrome by default.
- `.github/workflows/ci.yml` jobs: `quality`, `e2e`, `lighthouse`, `audit`,
  `docker` (main branch only). See section 5 for the remaining audit caveat.

## 5. Known limitations and technical debt

1. **No E2EE.** TLS in transit + server-side protections only; server-visible
   content is required by search, moderation, and AI tools. Never claim E2EE.
2. **Known dependency advisories.** `npm audit --omit=dev` reports 4 high
   advisories through `prisma@6` CLI/config dependencies (`deepmerge-ts@7.1.5`,
   `effect@3.21.0`). They are not in request-path runtime code but should be
   resolved by a tested Prisma 7 migration. nodemailer was upgraded to 11.1.0
   and verified through the E2E SMTP sink.
3. **Single-instance boundaries.** Rate limits, presence rooms, and scheduler
   ticks use in-process state; multi-replica deployments require the documented
   Redis adapters.
4. **No virtualization or visual regression suite yet.** See roadmap.
5. **Lighthouse LCP and INP.** Local Lighthouse scores meet the category
   budgets, but the measured LCP median (~2.56s) is narrowly above the 2.5s
   target and INP is not directly measured in the lab run. The hosted CI job
   has not yet run; no guarantee should be claimed until it is green in CI.
6. **E2E browser coverage.** Suite runs Chrome locally / Chromium in CI;
   Firefox/WebKit and real screen-reader passes are not automated.
7. **Build warnings.** Turbopack reports two non-fatal dynamic filesystem
   tracing warnings for the local storage resolver.
8. **SMTP path.** Verified against the local E2E SMTP sink, not a real external
   provider in this environment.
9. **Malware scanning.** Upload signature and extension checks run, but no
   antivirus engine ships; `MALWARE_SCAN_URL` must be configured for production
   scanning.
10. **PostgreSQL search is substring-based.** Message search uses parameterized
    case-insensitive `ILIKE` over the caller's conversation scope, accelerated
    by `pg_trgm` GIN indexes. Persian text search works without stemming,
    ranking, or normalization; `tsvector`/full-text search remains a future
    enhancement.
11. **Operational verification boundaries.** Docker was unavailable in this
    workspace, so `docker compose up`/image build were not executed locally
    (compose and CI configuration are provided); PgBouncer was not deployed or
    verified and remains a documented evaluation path. Local PostgreSQL runtime
    data, uploads, and `backups/` are git-ignored; never commit local database
    backups or `.env`.
