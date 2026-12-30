# Nova — Implementation Status

**Verification date:** 2026-12-30 (local Windows workspace, PostgreSQL 17 portable).
This document records what is implemented, what was actually verified, and what
is intentionally not implemented. Update it when measurements or status change.

## 1. Verification results

| Check | Command | Result |
| --- | --- | --- |
| TypeScript (strict) | `npm run typecheck` | Pass — 0 errors |
| ESLint | `npm run lint` | Pass — 0 errors, 33 warnings (React hook lint suggestions in settings/motion providers, unused test/server vars) |
| Unit + integration + security | `npm test` | Pass — 15 files, 155 tests on an isolated PostgreSQL test database (`nova_test`) |
| Production build | `npm run build` | Pass — Next.js 16.5.1 production build |
| End-to-end (Playwright, production build) | `npm run test:e2e` | Pass — 13 specs, 54 tests (51 baseline/motion + 2 structured-message specs + 1 screenshot-capture spec) against the isolated PostgreSQL E2E database |
| Prisma schema / migrations | `npx prisma validate`, `npm run db:deploy`, `npm run db:verify` | Pass — schema valid; 4 PostgreSQL migrations applied; 39 tables (38 application tables + `_prisma_migrations`), 108 indexes, 49 foreign keys, extensions `pg_trgm` and `plpgsql` |
| Structured-message integration | `npx vitest run tests/integration/structured-messages.test.ts` | Pass — 10 tests: rich-text persistence, poll voting limits, quiz reveal/lock, poll closure authorization, checklist member toggles, mismatched payload rejection, delete hiding poll/checklist |
| Rich-text unit | `npx vitest run tests/unit/rich-text.test.ts` | Pass — 11 tests including XSS-safe sanitization, nested formatting, snake_case preservation, entity caps |
| PostgreSQL benchmarks | `node scripts/benchmark-postgres.mjs` | Measured earlier on local PostgreSQL 17.12 — auth ~2.1 ms, listing ~15.0 ms, pagination ~4.8 ms, search ~14.7 ms, AI history list ~5.5 ms, concurrent writes 46.4 ops/s (100/100 distinct seqs); methodology in `docs/postgresql-migration.md` §7. Not re-run for the rich-messaging increment and not a production SLA |
| Dependency audit | `npm audit --omit=dev --audit-level=high` | 4 high transitive advisories remain via Prisma 6 CLI/config (`deepmerge-ts`, `effect`); not in request-path runtime code |
| Lighthouse CI (local, 3 runs on `/`, recorded pre-motion) | `npx @lhci/cli@0.18.0 autorun` | All assertions passed — Performance 97, Accessibility 100, Best Practices 96, SEO 100; LCP median 2.56s, CLS 0.000, TBT 22–28 ms. LCP target (< 2.5 s) narrowly missed; landing has since gained motion copy, so rerun in CI |
| CI workflow on GitHub Actions | `.github/workflows/ci.yml` | Configured with PostgreSQL 17 service; not yet executed on GitHub from this local workspace, and Docker was unavailable locally |

> Honest caveats: LCP target (< 2.5 s) was narrowly missed in the recorded local
> Lighthouse run; INP was not measured in that lab run. Motion/rich-message
> performance measurements below are static-analysis/operation counts, not
> profiler traces.

## 2. Feature status

| Area | Status | Evidence / notes |
| --- | --- | --- |
| Design tokens, light/dark/system themes, custom accent, density, font size, chat backgrounds, per-conversation appearance | Implemented and verified | `src/shared/appearance/*`, CSS variables in `globals.css`, Settings → Appearance, boot scripts; `appearance.test.ts` (6), `settings-preferences.test.ts` (6), `motion.spec.ts` E2E |
| Centralized motion engine | Implemented and verified | `src/shared/motion/*`: Full / Balanced (default unless OS reduced motion) / Minimal / No Animations / Follow System; 52 features across 6 categories; messaging, navigation, interface, decorative, media, AI controls; OS reduced-motion override; hidden-tab pause (`data-motion-hidden`); durations 1/0.85/0.5/0 scaled; `motion.test.ts` (19) |
| Animation Control Center | Implemented and verified | Settings → Appearance → Animations: mode cards, effective-mode + sync indicator, reduced-motion notice, live preview/replay, category override selectors, per-feature overrides, category/global reset; immediate `documentElement` update; local + server persistence with retry; 4 dedicated E2E tests |
| Messaging UX — rich text | Implemented and verified | Server-side parser (`src/shared/text/rich-text.ts`) converts composer markup to plain text + safe entities in `Message.entitiesJson`; `<RichText>` renders React nodes only; spoiler hidden until hover/focus; link protocols allowlisted; auto-links URLs; code/pre blocks. Tested unit/integration/E2E |
| Polls and quizzes | Implemented and verified | PostgreSQL `Poll`/`PollOption`/`PollVote`; composer dialog; single/multiple choice; anonymous flag; quiz correct answer hidden until answer/close and locked after first answer; author/admin close; live counts via WS `poll:updated`; viewer-specific `myVotes` never broadcast to others |
| Collaborative checklists | Implemented and verified | `Checklist`/`ChecklistItem`; composer dialog; shared toggles with optimistic UI + server-authoritative response; progress bar; done-by metadata; WS `checklist:updated` |
| Messaging core | Implemented | Optimistic send with retry/dismiss rollback, day grouping, reply/edit/delete-for-all/pin/react/forward, drafts, scheduled messages + tick publishing, typing/read/delivery states, cursor pagination with scroll anchoring |
| Folders / pin / archive / mute / bulk actions | Implemented | Folder CRUD max 20, pinned-first sorting, archive/mute, bounded bulk delete/forward with per-message authorization |
| Media uploads and viewing | Implemented | XHR progress/cancel/retry, extension + magic-byte validation, server-derived MIME, image lightbox zoom/download, audio controls, document links; optional scanner boundary (no scanner shipped) |
| Search | Implemented but incomplete | Caller-scoped PostgreSQL `ILIKE` accelerated by `pg_trgm` GIN indexes; API accepts sender/type/date/scope filters; UI only sends query/people search; no stemming or ranking |
| Save/export/delete account, sessions, 2FA, privacy/notifications | Implemented | Settings tabs + E2E coverage |
| Contextual AI actions + streaming AI panel | Implemented (existing) | Explicit consent, preview + user-driven insertion, provider adapters, quotas, server-authorized tools, execution history |
| Super admin console | Implemented (existing) | Conversation/message moderation, reports, audit, AI/system statistics |
| Real-time engine | Implemented (existing) | WebSocket auth, membership-checked rooms, typing/receipts/presence, reconnecting client; in-process hub; polling and checklist updates added |
| Bilingual EN/FA RTL/LTR | Implemented | Dictionary parity tests; locale persisted; new poll/checklist strings added in both languages |
| Delete-for-me | Missing | Explicitly rejected with `400`; no per-user message visibility table |
| Link previews / location / contact cards / GIFs / stickers | Missing | Links are safe anchors only; no SSRF-prone metadata fetch; contact/location types reserved without UI |
| Voice/video calls, E2EE, topics, channel comments, communities UI, stories UI, bots/mini-apps | Missing | Not claimed; see `docs/telegram-feature-parity.md` |
| Web Push delivery, OAuth, Redis adapters, virtualization, visual-regression baselines | Planned for future release | Schema/adapter boundaries documented; screenshot capture exists as documentation evidence but no pixel baseline/diffing |
| Malware scanner | Boundary only | `MALWARE_SCAN_URL` external service required; magic-byte/extension checks run in-process |
| PostgreSQL 17+ database | Implemented (verified) | PostgreSQL-only runtime, native JSONB, 4 migrations, backup/restore scripts, isolated test/E2E databases |

## 3. Test coverage summary

- **Unit (8 files, 61 tests):** i18n parity, navigation `safeNextPath`,
  password hashing, rate limiting, storage helpers, motion preferences (19),
  appearance preferences (6), rich-text parser (11).
- **Integration (5 files, 44 tests):** messaging services (10), feature routes
  (6), PostgreSQL database reliability (12), settings motion/appearance API (6),
  structured rich/poll/checklist messages (10).
- **Security (2 files, 50 tests):** IDOR/BOLA, cross-user search leakage,
  privilege escalation, CSRF/content-type enforcement, brute-force limits,
  session revocation, admin authorization/audit, field encryption at rest, file
  authorization, AI tool authorization.
- **E2E (13 specs, 54 tests):** auth/2FA/password reset, messaging lifecycle,
  realtime, invites, settings, AI streaming/consent, super admin, i18n/RTL,
  mobile layout, landing/folders/bulk/lightbox/contextual AI, central motion +
  appearance controls (4), structured rich messages/polls/checklists (2), and a
  deterministic documentation screenshot capture spec (4 PNGs in
  `docs/screenshots/`).

## 4. Architecture and new-increment notes

- **Centralized motion architecture:** policy resolution lives in
  `src/shared/motion/motion-config.ts` and `motion-preferences.ts`; React
  integration in `motion-context.ts` / `motion-provider.tsx`; Framer Motion
  variants in `motion-presets.ts`; CSS semantic classes gated by
  `data-motion-*` attributes in `globals.css`. Precedence: OS reduced-motion
  forces `none` → global mode → feature override → category override →
  category default. Decorative animation disables without breaking functional
  focus/status feedback.
- **Server sync:** `PATCH /api/settings` sanitizes and replaces versioned motion
  payloads (enabling reset), merges unversioned partial patches, and merges
  appearance fields. Unauthenticated/offline clients keep safe local prefs.
- **Structured messages:** `Message` carries `entitiesJson` plus 1:1 `Poll` or
  `Checklist` relations. `POST /api/messages/:id` extends its discriminated
  action union with `vote`, `closePoll`, and `toggleChecklistItem`; all actions
  are re-authorized by membership and object ownership. Broadcast events omit
  viewer-specific vote selections.
- **Migration:** `20261226183611_rich_messaging` creates `Poll`, `PollOption`,
  `PollVote`, `Checklist`, `ChecklistItem` with unique vote constraint and
  cascade deletes; all tables remain PostgreSQL-native.

## 5. Known limitations and technical debt

1. **No E2EE.** TLS in transit + server-side protections only; server-visible
   content is required by search, moderation, and AI tools. Never claim E2EE.
2. **Known dependency advisories.** 4 high transitive advisories through
   `prisma@6` CLI/config dependencies; resolve via tested Prisma 7 migration.
3. **Single-instance boundaries.** Rate limits, presence rooms, and scheduler
   ticks use in-process state; multi-replica requires Redis adapters.
4. **No virtualization and no pixel-baseline visual regression yet.** Loaded
   windows are bounded by cursor pagination; screenshots are documentation
   artifacts only. See roadmap.
5. **Screenshot capture** (`tests/e2e/screenshots.spec.ts`) writes deterministic
   PNGs for docs/evidence; it does not fail on pixel differences.
6. **Structured message gaps.** Forwarding a poll/checklist copies the message
   row/content but not its nested poll/checklist relations or votes; scheduled
   publishing handles the relations through the included message query, but
   forwarding parity remains incomplete. Delete-for-me is unsupported.
7. **Search** remains substring-only with API-only filters; no full-text
   ranking/stemming.
8. **No calls or E2EE** — see parity matrix; Calls view honestly reports
   unavailable.
9. **SMTP / malware scanning boundaries.** Real external SMTP and antivirus
   services were not exercised; E2E uses a local SMTP sink and scanner URL hook.
10. **Operational verification boundaries.** Docker was unavailable locally;
    compose/CI configs are provided but not executed; PgBouncer not deployed.
11. **Build warnings.** Production build emits non-fatal Turbopack tracing
    warnings for dynamic storage resolution; build regenerates
    `next-env.d.ts` and `tsconfig.tsbuildinfo`, which are restored before commits.
12. **Landing/research evidence.** Required Telegram URLs could not be fetched
    from this environment; `docs/telegram-feature-parity.md` records this
    explicitly and was written from documented knowledge + repository audit.
