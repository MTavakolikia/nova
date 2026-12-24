# Nova Messenger

A production-oriented, Telegram-inspired web messenger with a deeply integrated AI assistant platform. Real-time messaging, private chats, groups, broadcast channels, secure file sharing, and a provider-agnostic AI layer — all behind server-side authorization.

> **Not affiliated with Telegram.** Nova is an independent product with its own branding, implementation, and infrastructure.

---

## Feature overview

**Authentication & accounts**
- Email + password registration/login (Argon2id, OWASP parameters), uniform error responses (no user enumeration)
- Email verification & password reset (single-use, hashed, expiring tokens)
- Optional TOTP two-factor authentication with recovery codes (secrets AES-256-GCM encrypted at rest)
- Session management: rotation on login, HttpOnly/SameSite/Secure cookies, hashed tokens, per-session revocation, device list
- Profile, username, bio/status, avatar, account export, account deletion

**Messaging**
- Private conversations, groups (roles/permissions, invite links with expiry + usage limits, slow mode), broadcast channels (subscriber roles, view-count-ready)
- Real-time delivery over WebSocket: presence, typing, delivered/read receipts, multi-device fan-out, reconnection with exponential backoff + jitter, heartbeats
- Message lifecycle: `pending → sent → delivered → read` (explicit states, receipts persisted in DB), edit (with history), delete-for-everyone, reply, forward, pin, reactions, drafts, scheduled messages
- Text, images, video, audio, documents; magic-byte signature validation; 50 MB cap; malware-scan pipeline boundary
- Cursor pagination, global + in-conversation search, unread counters

**AI assistant platform**
- Streaming chat with a provider-agnostic adapter layer: built-in managed provider (works out of the box), OpenAI / OpenRouter / Google Gemini (OpenAI-compatible endpoints), Anthropic Messages API
- Per-conversation model selection, usage + token tracking, daily quotas, cost estimation
- Guard-railed tool calling: `search_messages`, `summarize_conversation`, `draft_message`, `translate_message`, `create_reminder`, `search_files` — zod-validated args, server-side membership re-verification, audit trail, timeouts, no irreversible actions
- Prompt-injection defenses: provider context is strictly scoped to the AI conversation; tool results are wrapped as untrusted data; system prompt forbids following instructions embedded in data
- Quick actions: rewrite, grammar, translate, summarize, tone, smart replies, explain code

**Privacy & UX**
- Privacy controls (last-seen, photo visibility, read receipts), blocking, reporting, in-app notifications, browser notifications (content hidden by default)
- Dark/light themes, English + Persian with full RTL/LTR support, locale-aware formatting
- Responsive desktop + mobile layouts, keyboard navigation, ARIA labeling

**Super admin**
- Env-provisioned super admin bootstrap with Argon2id password hashing and production fail-fast checks
- Full admin console (visible only to `SUPER_ADMIN`): overview, users, conversations, messages, reports, audit log, AI/system usage
- User lifecycle controls (create/edit/suspend/restore/delete, password reset, session revocation), content moderation, report triage, and immutable audit trails
- Server-side `SUPER_ADMIN` authorization on every admin API; admin mutations are rate-limited and audited

---

## Quick start (local)

```bash
# 1. Install
npm install

# 2. Configure
cp .env.example .env          # then edit (generate SERVER_ENCRYPTION_KEY!)
# openssl rand -hex 32

# 3. Database (SQLite for local dev — see docs/deployment.md for PostgreSQL)
npm run db:push

# 4. Seed demo data (optional)
npm run db:seed               # alice@nova.demo / bob@nova.demo / carol@nova.demo (NovaDemo!2026x)

# 5. Run
npm run dev                   # http://localhost:3000 — app + WebSocket on one port
```

The dev server exposes **everything on port 3000**: pages, REST APIs, and the WebSocket endpoint at `/ws` (single origin; the client derives `ws://`/`wss://` from the page protocol).

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Dev server (custom Node server: HTTP + WS) with hot reload |
| `npm run build` / `npm start` | Production build / serve |
| `npm run typecheck` | TypeScript strict check |
| `npm run lint` | ESLint (flat config) |
| `npm test` | Vitest unit + integration + security suites |
| `npm run test:e2e` | Playwright end-to-end suite (needs built app + Google Chrome) |
| `npm run db:push` / `db:migrate` / `db:deploy` | Schema sync / dev migrations / production migrations |
| `npm run db:seed` | Demo data (idempotent) |

## Environment variables

All variables are documented with examples in [`.env.example`](.env.example). Highlights:

- **Required:** `DATABASE_URL`, `SERVER_ENCRYPTION_KEY` (32+ bytes)
- **Super admin (required in production):** `SUPER_ADMIN_EMAIL`, `SUPER_ADMIN_USERNAME`, `SUPER_ADMIN_PASSWORD` (12-128 chars) provision or promote the super admin on server startup; `SUPER_ADMIN_NAME` is optional. The password is Argon2id-hashed at rest and a changed password revokes existing sessions.
- **AI providers (optional):** the built-in managed provider needs no key; set `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY` to enable more. Keys are server-side only and never reach the browser bundle or logs.
- **Storage (optional):** `STORAGE_DRIVER=local` (default) or `s3` (S3-compatible driver with SigV4 signing; see `docs/deployment.md`)
- **Email (optional locally):** real SMTP via nodemailer when `SMTP_HOST` is set; without it the dev transport prints verification/reset links to the server log — development only (production refuses fake delivery)
- **Cron:** set `CRON_SECRET` (16+ chars, required in production) so the background-job endpoint (`POST /api/jobs/tick`) can be called; `server.js` runs it in-process every minute unless `ENABLE_INTERNAL_SCHEDULER=false`

## Documentation

| Document | Contents |
| --- | --- |
| [docs/architecture.md](docs/architecture.md) | System design, layers, real-time engine, AI orchestration, database schema rationale |
| [docs/security.md](docs/security.md) | Threat model, security controls per OWASP areas, E2EE status (honest), AI security |
| [docs/api.md](docs/api.md) | REST + WebSocket API contracts |
| [docs/deployment.md](docs/deployment.md) | Local dev, Docker, VPS, managed hosting, PostgreSQL migration path, backups |
| [docs/limitations.md](docs/limitations.md) | Known limitations and unimplemented areas, stated honestly |

## Testing

```bash
npm test          # unit, integration and security suites
npm run typecheck # strict TS, zero errors
npm run lint      # ESLint, zero errors
npm run build     # production build
npm run test:e2e  # Playwright end-to-end suite (run after npm run build)
```

The security suite covers IDOR/BOLA, unauthorized conversation access, cross-user search leakage, privilege escalation, CSRF origin enforcement, content-type validation, brute-force rate limiting, session revocation, file access authorization, AI tool authorization, secret encryption at rest, and response-header hardening.

### End-to-end tests

The Playwright suite lives in `tests/e2e/` and runs against the production build (`npm run build` first). It uses the locally installed Google Chrome (`channel: "chrome"` in `playwright.config.ts`), so no Playwright browser download is required.

`tests/e2e/start-server.mjs` starts the production server on an isolated port (`3105` by default, override with `E2E_PORT`) with:

- a temporary copy of the SQLite database in `.e2e-tmp/` and an isolated uploads directory, so `db/custom.db` and real uploads are never mutated;
- an in-process SMTP sink that captures verification, password-reset and invite emails to `.e2e-tmp/emails.jsonl`;
- a mock OpenAI-compatible streaming upstream, so AI chat streaming and stop-generation are tested without external credentials or network calls.

Coverage spans authentication/2FA/password reset, messaging lifecycle (attachments, drafts, scheduling, search, archive, members, invites, reports), real-time presence/typing/receipts/websocket authorization, invite joins, settings/data export/account deletion, AI streaming/consent/history controls, Persian RTL/localization, themes and mobile layout. Run a single spec with `node scripts/run.mjs npx playwright test tests/e2e/auth.spec.ts`.

## Deployment

Docker and Docker Compose files are provided (`Dockerfile`, `docker-compose.yml`) together with an nginx reverse-proxy configuration (`infrastructure/nginx/`) and a GitHub Actions CI pipeline (`.github/workflows/ci.yml`). The Compose stack runs the app (SQLite on a persistent volume, migrations applied on start) behind nginx with optional SMTP/S3 via `.env`. Full instructions — including the PostgreSQL migration path for production — are in [docs/deployment.md](docs/deployment.md).
