# Nova Messenger

> A production-oriented, Telegram-inspired web messenger with a deeply integrated AI assistant platform.

Nova combines real-time messaging (private chats, groups, channels, media sharing) with a provider-agnostic AI layer that can search, summarize, draft, and translate — always under explicit user consent and server-side authorization.

> **Not affiliated with Telegram.** Nova is an independent product with its own branding, implementation, and infrastructure.

---

## Table of contents

- [What Nova does](#what-nova-does)
- [At a glance](#at-a-glance)
- [How the system works](#how-the-system-works)
- [Core flows (diagrams)](#core-flows-diagrams)
- [Feature overview](#feature-overview)
- [Project map](#project-map)
- [Quick start](#quick-start)
- [Scripts](#scripts)
- [Environment variables](#environment-variables)
- [Testing](#testing)
- [Deployment](#deployment)
- [Security model](#security-model)
- [Documentation](#documentation)

---

## What Nova does

Nova is a **single-origin full-stack application** written in TypeScript. It has three cooperating layers:

1. **Web client** — Next.js App Router + React 19, Zustand for client state, TanStack Query for server state, a single shared WebSocket client for real-time events.
2. **Server** — a custom Node.js HTTP server that serves both Next.js routes/APIs and the WebSocket hub on **one port** (`3000`), plus an in-process scheduler for background jobs.
3. **Persistence & integrations** — Prisma ORM + **PostgreSQL 17+** (the only supported database), local or S3-compatible file storage, SMTP email, and pluggable AI provider adapters.

Everything a user can do (send a message, join a group, call an AI tool) is **authorized server-side**. Clients never decide permissions; the server's policy layer is the single source of truth.

---

## At a glance

| Aspect | Choice |
| --- | --- |
| Language | TypeScript (strict), Node.js ≥ 20 |
| Frontend | Next.js 16 (App Router), React 19, Tailwind CSS v4, Radix UI, Framer Motion |
| Real-time | Native `ws` hub (`server/ws/hub.mjs`) on the same port as HTTP |
| API | Next.js route handlers wrapped by `withApi` (validation, rate limits, auth) |
| Database | Prisma ORM + PostgreSQL 17+ only (native JSONB, query-driven indexes; SQLite/file URLs rejected) |
| Auth | Custom session auth: Argon2id, hashed opaque session tokens, optional TOTP 2FA |
| AI | Provider adapters: built-in managed provider, OpenAI, OpenRouter, Gemini (OpenAI-compatible), Anthropic |
| Storage | Local filesystem or S3-compatible object storage (SigV4) |
| i18n | English + Persian (full RTL/LTR), cookie-persisted locale |
| Testing | Vitest (unit/integration/security) + Playwright (E2E against production build) |

---

## How the system works

### High-level architecture

```mermaid
flowchart TB
    subgraph Client["Browser (single origin :3000)"]
        UI["Next.js App Router UI<br/>React 19 components"]
        Z["Zustand stores<br/>session · realtime · theme"]
        TQ["TanStack Query<br/>server-state cache"]
        WS["Shared WS client<br/>use-ws (backoff + jitter)"]
        UI --> Z
        UI --> TQ
        UI <--> WS
    end

    subgraph Node["Custom Node server (server.js)"]
        HTTP["HTTP handler<br/>Next.js pages + API routes"]
        HUB["WebSocket hub<br/>/ws (rooms · presence · receipts)"]
        CRON["In-process scheduler<br/>POST /api/jobs/tick"]
        HTTP --- HUB
        CRON --> HTTP
    end

    subgraph App["Application layers"]
        API["API route handlers<br/>withApi: auth · zod · rate limit"]
        SVC["Services<br/>messaging · conversations · AI chat"]
        POL["Policies<br/>authorization decisions"]
        AI["AI orchestrator + adapters<br/>zai · openai · anthropic · gemini"]
        STOR["Storage driver<br/>local · s3"]
        SEC["Security utilities<br/>crypto · audit · headers"]
        API --> SVC
        SVC --> POL
        SVC --> AI
        SVC --> STOR
        SVC --> SEC
    end

    subgraph Data["Persistence & external"]
        DB[("PostgreSQL 17+")]
        FS[("Local uploads /<br/>S3 bucket")]
        SMTP["SMTP"]
        LLM["External AI providers"]
    end

    UI -- "HTTPS fetch" --> HTTP
    WS -- "wss://" --> HUB
    HTTP --> API
    SVC --> DB
    STOR --> FS
    SEC --> SMTP
    AI --> LLM
```

**Key property:** pages, REST APIs, and WebSocket all share **one port and one origin**. The browser derives `ws://`/`wss://` from the page protocol, so deployments behind TLS-terminating proxies need no extra configuration.

### Request lifecycle (how an API call is handled)

Every REST route goes through the same pipeline. Authorization is checked by policies, never by components or raw queries.

```mermaid
sequenceDiagram
    autonumber
    participant C as Browser
    participant S as server.js
    participant R as Route handler
    participant M as withApi middleware
    participant P as Policy layer
    participant SV as Service
    participant DB as Prisma / DB
    participant WS as WS hub

    C->>S: HTTPS request
    S->>S: Stamp real client IP, size guard
    S->>R: Next.js handler
    R->>M: withApi(handler)
    M->>M: Rate limit · JSON schema (zod) · Origin/CSRF check
    M->>M: Resolve session cookie → hashed token lookup
    M->>R: Authenticated context (userId, session)
    R->>SV: Call service
    SV->>P: canAccessConversation / canModerate / ...
    P->>DB: Membership & role lookup
    P-->>SV: Allowed / denied
    SV->>DB: Transaction (write + seq allocation + audit)
    SV-->>WS: Best-effort publish (message:new, receipts, ...)
    SV-->>R: Result
    R-->>C: JSON response (hardened headers)
```

### Real-time engine

The WebSocket hub lives in `server/ws/hub.mjs` (plain ESM, outside Next's compiler).

```mermaid
flowchart LR
    subgraph Auth["Connection auth"]
        A1["Upgrade to /ws"] --> A2["Hash session cookie"]
        A2 --> A3{"Session valid<br/>and not revoked?"}
        A3 -- No --> A4["Close 4001 unauthorized"]
        A3 -- Yes --> A5["Register user → Set&lt;WebSocket&gt;<br/>(multi-device)"]
    end

    subgraph Subscribe["Rooms"]
        B1["Client: subscribe(conversationId)"] --> B2{"Server-side<br/>membership check"}
        B2 -- Yes --> B3["Join room"]
        B2 -- No --> B4["Ignore / deny"]
    end

    subgraph Events["Events"]
        C1["Client → server:<br/>heartbeat · subscribe · typing<br/>read · delivered"]
        C2["Server → client:<br/>message:new/updated/deleted<br/>reactions · receipts · presence<br/>typing · notification · conversation:updated"]
    end

    subgraph Delivery["Delivery semantics"]
        D1["publishToUser<br/>(all devices of one user)"]
        D2["publishToConversation<br/>(room subscribers)"]
        D3["publishToMembers<br/>(DB member list → all devices)"]
    end
```

**Important invariant:** the **database is the source of truth**; WebSocket delivery is an accelerator. Successful socket writes are never treated as proof of delivery. Explicit states are persisted:

```mermaid
stateDiagram-v2
    [*] --> pending : client sends
    pending --> sent : persisted with global seq
    sent --> delivered : recipient ACKs (MessageDeliveryReceipt)
    delivered --> read : recipient sends read up-to-seq (MessageReadReceipt)
    sent --> edited : edit (history in MessageEdit)
    sent --> deleted : delete for everyone (deletedForAll)
```

- **Ordering:** server-allocated global `seq` inside the creation transaction → stable pagination and read-position tracking.
- **Reconnect:** exponential backoff with jitter (1s → 30s cap), automatic room re-subscription, read-position catch-up.
- **Scale-out path:** the hub is an in-process equivalent of Redis Pub/Sub; multi-instance deployments swap the publish functions to Redis without changing call sites.

### AI orchestration

The AI assistant is a first-class, guard-railed subsystem. It **never** has implicit access to messenger content.

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant API as /api/ai/*
    participant Chat as Chat orchestrator
    participant Reg as Provider registry
    participant P as External provider
    participant Tool as Tool executor
    participant PII as Policy (membership recheck)
    participant DB as DB (AIConversation · AIMessage · AIUsage · AIExecution)

    U->>API: Send prompt (conversation + model)
    API->>API: Consent, quota, rate limit checks
    API->>Chat: streamChat(...)
    Chat->>DB: Persist user message
    Chat->>Reg: Resolve adapter for selected model
    Chat->>P: Stream request (AI-conversation context only)
    loop Bounded tool loop (max 3 iterations)
        P-->>Chat: tool_call (zod-validated args)
        Chat->>Tool: Execute with 20s timeout
        Tool->>PII: Re-verify caller membership/access
        PII-->>Tool: Allowed / denied
        Tool->>DB: Record AIExecution (status, duration)
        Tool-->>Chat: Result wrapped as untrusted <<<DATA>>>
        Chat->>P: Continue with tool result
    end
    P-->>Chat: Token stream
    Chat-->>U: Streamed response (SSE)
    Chat->>DB: Persist assistant message + AIUsage (tokens, cost)
```

**Provider adapters** (one interface: async generator of stream events):

| Adapter | Covers | Notes |
| --- | --- | --- |
| `zai.ts` | Built-in managed provider | Works out of the box with no key; parses raw SSE, falls back to chunked completion |
| `openai-compatible.ts` | OpenAI, OpenRouter, Gemini (OpenAI-compatible), custom base URL | Standard function-calling protocol |
| `anthropic.ts` | Anthropic Messages API | `tool_use` / `tool_result` mapping |

**Guard rails:**
- Messenger context reaches the model **only** through explicitly invoked, zod-validated tools (`search_messages`, `summarize_conversation`, `draft_message`, `translate_message`, `create_reminder`, `search_files`). Each tool re-verifies the caller's membership server-side.
- Tool executions are audited (`AIExecution`), time-bounded (20s), and cannot perform irreversible actions.
- Tool/file content is wrapped in `<<<DATA>>>` markers and the system prompt instructs the model to treat it as untrusted (prompt-injection defense in depth).
- External AI processing requires explicit user consent (`UserAISettings.providerConsent`); daily token quotas and retention windows are enforced.

### Background jobs

Next.js route handlers cannot own long-lived timers across restarts, so `server.js` calls `/api/jobs/tick` internally every 60s (when `CRON_SECRET` is set and the internal scheduler is enabled) or an external scheduler can call it.

```mermaid
flowchart LR
    T["POST /api/jobs/tick<br/>Bearer CRON_SECRET"] --> S1["Publish due<br/>scheduled messages"]
    T --> S2["Deliver due<br/>AI reminders<br/>to notifications"]
    T --> S3["Expire stale<br/>verification tokens"]
    T --> S4["Purge expired<br/>AI conversations<br/>per retention"]
    S1 --> DB[("Database")]
    S2 --> DB
    S3 --> DB
    S4 --> DB
```

### Authentication flow

```mermaid
flowchart TD
    A["Register: email + password"] --> B["Argon2id hash<br/>(OWASP params)"]
    B --> C["Create user + Saved Messages<br/>+ AI settings"]
    C --> D["Send verification email<br/>(single-use hashed token)"]
    D --> E["User verifies email"]
    E --> F["Login: email + password"]
    F --> G{"TOTP 2FA enabled?"}
    G -- Yes --> H["Verify TOTP or recovery code"]
    G -- No --> I["Create session"]
    H --> I
    I --> J["Rotate session token<br/>store SHA-256 hash only"]
    J --> K["Set HttpOnly · SameSite · Secure cookie"]
    K --> L["All API + WS requests<br/>authenticate via cookie"]
```

- Uniform error responses prevent user enumeration.
- Sessions can be listed per device and revoked individually; password change revokes sessions.
- TOTP secrets are AES-256-GCM encrypted at rest; recovery codes are hashed.

### Data model

```mermaid
erDiagram
    User ||--o{ Session : has
    User ||--o{ ConversationMember : joins
    User ||--o| TwoFactorSecret : secures
    User ||--o{ Message : sends
    User ||--o{ FileAsset : owns
    User ||--o| UserAISettings : configures
    User ||--o{ AIConversation : owns
    User ||--o{ AIUsage : consumes
    User ||--o{ AIExecution : triggers
    User ||--o{ Notification : receives
    User ||--o{ AuditLog : generates
    User ||--o{ Report : files

    Conversation ||--o{ ConversationMember : contains
    Conversation ||--o{ Message : holds
    Conversation ||--o{ GroupInvitation : shares

    Message ||--o{ MessageAttachment : attaches
    Message ||--o{ MessageReaction : reacts
    Message ||--o{ MessageReadReceipt : readBy
    Message ||--o{ MessageDeliveryReceipt : deliveredTo
    Message ||--o{ MessageEdit : edited
    Message }o--o| Message : repliesTo
    Message }o--o| Message : forwardsFrom

    FileAsset ||--o{ MessageAttachment : referencedBy

    AIProvider ||--o{ AIModel : exposes
    AIModel ||--o{ AIConversation : usedBy
    AIConversation ||--o{ AIMessage : contains
    AIConversation ||--o{ AIExecution : logs

    User ||--o{ ChatFolder : organizes
    ChatFolder ||--o{ ConversationMember : groups
```

Schema details live in [`prisma/schema.prisma`](prisma/schema.prisma). JSON model fields are native PostgreSQL `jsonb` columns (`Prisma Json`), always serialized through validated helpers (`jsonInput` / parse helpers). See [`docs/postgresql-migration.md`](docs/postgresql-migration.md).

### Project map

```text
nova/
├─ server.js               Custom Node server: HTTP + WS + scheduler + super-admin bootstrap
├─ server/ws/              WebSocket hub (plain ESM): auth, rooms, presence, fan-out
├─ prisma/schema.prisma    PostgreSQL schema + migrations (only supported database)
├─ src/
│  ├─ app/
│  │  ├─ (auth)/           Login, register, verify, reset, forgot password
│  │  ├─ app/              Authenticated application shell (messenger + admin + settings)
│  │  ├─ join/[token]/     Public group invite landing page
│  │  └─ api/              REST endpoints (auth, conversations, messages, files, ai, admin, jobs, ...)
│  ├─ features/            UI feature modules: auth, messaging, ai, contacts, settings, admin
│  ├─ hooks/               Shared hooks (use-ws singleton, etc.)
│  ├─ stores/              Zustand stores (session, realtime, theme)
│  ├─ lib/                 i18n dictionaries, formatting, shared client utilities
│  └─ server/
│     ├─ auth/             Password hashing, sessions, tokens, 2FA
│     ├─ policies/         Authorization source of truth
│     ├─ services/         Business logic (messaging, conversations, AI chat)
│     ├─ ai/providers/     Provider adapters + registry
│     ├─ storage/          Local / S3 drivers
│     ├─ security/         Rate limiting, crypto, API hardening
│     └─ admin/            Admin console services
├─ scripts/                Seed data, cross-platform command runner, E2E server launcher
├─ tests/                  Unit, integration, security, and E2E suites
└─ docs/                   Architecture, security, API, deployment, limitations
```

---

## Feature overview

**Authentication & accounts**
- Email + password registration/login (Argon2id, OWASP parameters); uniform error responses (no user enumeration)
- Email verification & password reset (single-use, hashed, expiring tokens)
- Optional TOTP two-factor authentication with recovery codes (secrets AES-256-GCM encrypted at rest)
- Session management: rotation on login, HttpOnly/SameSite/Secure cookies, hashed tokens, per-session revocation, device list
- Profile, username, bio/status, avatar, account export, account deletion

**Messaging**
- Private conversations, groups (roles/permissions, invite links with expiry + usage limits, slow mode), broadcast channels (subscriber roles, view counts)
- Real-time delivery over WebSocket: presence, typing, delivered/read receipts, multi-device fan-out, reconnect with exponential backoff + jitter, heartbeats
- Message lifecycle: `pending → sent → delivered → read`, edit with history, delete-for-everyone, reply, forward, pin, reactions, drafts, scheduled messages; optimistic send with retry/dismiss rollback
- Rich text: Markdown-like composer formatting (`**bold**`, `*italic*`, `__underline__`, `~~strike~~`, `||spoiler||`, inline/fenced code, `[label](https://…)` and bare URLs) parsed server-side into plain text + safe `entitiesJson`; rendered as React nodes only (no raw HTML), with allowlisted link protocols
- Structured messages: polls (single/multiple choice, anonymous), quizzes with hidden/locked answers, and collaborative checklists — PostgreSQL-backed with composer dialogs, live cards, vote/close/toggle APIs, WS `poll:updated`/`checklist:updated`, and integration/E2E coverage
- Multi-select bulk delete/forward with bounded batches; chat folders (max 20 per user), pin/archive/mute, pinned-first sorting
- Attachments: images, audio, documents and other allowlisted files; XHR upload progress/cancel/retry; image lightbox with zoom/download; magic-byte validation, server-derived MIME types, 50 MB cap, malware-scan pipeline boundary
- Cursor pagination (50 messages/page) with load-older scroll anchoring and per-chat scroll restoration; global + in-conversation search (PostgreSQL ILIKE with `pg_trgm` indexes); unread counters

**AI assistant platform**
- Streaming chat across a provider-agnostic adapter layer (built-in managed provider works with no key; OpenAI / OpenRouter / Gemini / Anthropic supported)
- Per-conversation model selection, token usage tracking, daily quotas, cost estimation, retention controls
- Guard-railed tool calling: `search_messages`, `summarize_conversation`, `draft_message`, `translate_message`, `create_reminder`, `search_files`
- Quick actions: rewrite, grammar, translate, summarize, tone, smart replies, explain code
- Contextual per-message and composer AI actions show a preview and only insert/replace/append into the draft when the user chooses; AI never sends messages implicitly
- Explicit consent before content is sent to external providers; prompt-injection defenses

**Privacy & UX**
- Privacy controls (last-seen, photo visibility, read receipts), blocking, reporting, in-app notifications
- Truthful bilingual public landing page with embedded login and product preview
- Design system tokens (colors, surfaces, typography, spacing, radii, elevation, motion, z-index, breakpoints, variants) exposed as CSS variables; light/dark/system themes, custom accent, density, font size, chat backgrounds and per-conversation appearance overrides
- Centralized motion engine (`src/shared/motion/`) with Full / Balanced (default unless OS reduced motion) / Minimal / No Animations / Follow System modes, independent category overrides for messaging, navigation, interface, decorative, media and AI, 52 per-feature overrides, OS reduced-motion override, hidden-tab pause, and immediate apply with local + server persistence; configured from **Settings → Appearance → Animations**
- English + Persian with full RTL/LTR support, locale-aware formatting
- Responsive desktop/mobile three-panel workspace with mobile chat switching, keyboard navigation, skip link, accessible modal focus handling, reduced-motion support, and ARIA labeling
- Honest parity matrix at [`docs/telegram-feature-parity.md`](docs/telegram-feature-parity.md) with per-feature status, gaps, architecture dimensions and priorities; documentation screenshots under `docs/screenshots/`

**Super admin**
- Env-provisioned super admin bootstrap with Argon2id hashing and production fail-fast checks
- Full admin console (`SUPER_ADMIN` only): overview, users, conversations, messages, reports, audit log, AI/system usage
- User lifecycle controls (create/edit/suspend/restore/delete, password reset, session revocation), content moderation, report triage, immutable audit trail
- Server-side `SUPER_ADMIN` authorization on every admin API; admin mutations are rate-limited and audited

---

## Quick start

```bash
# 1. Install dependencies
npm install

# 2. Configure environment
cp .env.example .env          # set SERVER_ENCRYPTION_KEY (openssl rand -hex 32),
                              # CRON_SECRET and matching PostgreSQL credentials

# 3. Start PostgreSQL 17+ (Docker Compose) and apply migrations
npm run db:up                 # docker compose up -d postgres (loopback-only port)
npm run db:migrate            # prisma migrate dev (DIRECT_URL preferred)

# 4. Seed demo data (optional)
npm run db:seed               # alice@nova.demo / bob@nova.demo / carol@nova.demo — password: NovaDemo!2026x

# 5. Run
npm run dev                   # http://localhost:3000 — pages + REST API + WebSocket (/ws) on one port
```

No Docker? Point `DATABASE_URL` (and optional `DIRECT_URL`) at any PostgreSQL 17+
server, then run `npm run db:deploy` (or `db:migrate`). SQLite/file URLs are
rejected at startup; there is no SQLite fallback. See [docs/deployment.md](docs/deployment.md).

---

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Dev server (custom Node server: HTTP + WS) with hot reload |
| `npm run build` / `npm start` | Production build / serve |
| `npm run typecheck` | TypeScript strict check |
| `npm run lint` | ESLint (flat config) |
| `npm test` | Vitest unit, integration, and security suites |
| `npm run test:e2e` | Playwright end-to-end suite (needs built app + Google Chrome) |
| `npm run db:up` / `db:down` | Start/stop Docker Compose PostgreSQL 17 |
| `npm run db:migrate` / `db:deploy` | Dev migrations (`prisma migrate dev`) / production migrations (`prisma migrate deploy`) |
| `npm run db:check` / `db:verify` / `db:inspect` | Connectivity/migration check / strict schema+FK+index audit / row counts, indexes, extensions, size |
| `npm run db:seed` | Demo data (idempotent, PostgreSQL fail-fast) |
| `npm run db:backup` / `db:restore` | Verified `pg_dump` backup (optional AES-256-GCM encryption, retention) / checksum-verified restore |
| `npm run test:e2e` | Playwright E2E on an isolated PostgreSQL E2E database |

---

## Environment variables

All variables are documented with examples in [`.env.example`](.env.example). Highlights:

- **Required:** `DATABASE_URL` (PostgreSQL URL), `SERVER_ENCRYPTION_KEY` (32+ bytes); `DIRECT_URL` is optional and used for migrations/backups when `DATABASE_URL` points at a pooler
- **Optional database tuning:** `DB_CONNECTION_LIMIT`, `DB_POOL_TIMEOUT_SECONDS`, `DB_CONNECT_TIMEOUT_SECONDS`; `BACKUP_ENCRYPTION_KEY`, `BACKUP_RETENTION_DAYS` for backups
- **Super admin (required in production):** `SUPER_ADMIN_EMAIL`, `SUPER_ADMIN_USERNAME`, `SUPER_ADMIN_PASSWORD` (12–128 chars) provision or promote the super admin on startup; `SUPER_ADMIN_NAME` is optional. The password is Argon2id-hashed at rest, and changing it revokes existing sessions.
- **AI providers (optional):** the built-in managed provider needs no key; set `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY` to enable more. Keys are server-side only and never reach the browser bundle or logs.
- **Storage (optional):** `STORAGE_DRIVER=local` (default) or `s3` (S3-compatible driver with SigV4 signing; see `docs/deployment.md`)
- **Email (optional locally):** real SMTP via nodemailer when `SMTP_HOST` is set; without it, the dev transport prints verification/reset links to the server log — development only (production refuses fake delivery)
- **Cron:** `CRON_SECRET` (16+ chars, required in production) authorizes `POST /api/jobs/tick`. `server.js` runs it in-process every minute unless `ENABLE_INTERNAL_SCHEDULER=false`.

---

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

The Playwright suite lives in `tests/e2e/` and runs against the production build. Local runs use the locally installed Google Chrome (`channel: "chrome"` in `playwright.config.ts`), so no browser download is required; CI sets `PLAYWRIGHT_CHANNEL=chromium` and installs Playwright's bundled Chromium.

`tests/e2e/start-server.mjs` starts the production server on an isolated port (`3105` by default, override with `E2E_PORT`) with:

- an isolated PostgreSQL E2E database (derived from `E2E_DATABASE_URL` or `DATABASE_URL` with `_e2e` appended, reset/migrated with `prisma migrate reset` before startup) and an isolated uploads directory, so the development/production database is never mutated;
- an in-process SMTP sink capturing verification, password-reset, and invite emails to `.e2e-tmp/emails.jsonl`;
- a mock OpenAI-compatible streaming upstream so AI streaming and stop-generation are tested without external credentials or network calls.

Coverage spans auth/2FA/password reset, messaging lifecycle (attachments, drafts, scheduling, search, archive, members, invites, reports), real-time presence/typing/receipts/WebSocket authorization, invite joins, settings/data export/account deletion, AI streaming/consent/history controls, Persian RTL/localization, themes, mobile layout, centralized motion/appearance controls (global modes, category + per-feature overrides, reduced-motion live override, hidden-tab pause, persistence/reset), rich-text rendering/XSS safety, polls/quizzes/closing, collaborative checklists, and a deterministic documentation screenshot capture (`tests/e2e/screenshots.spec.ts`). Run a single spec with `node scripts/run.mjs npx playwright test tests/e2e/auth.spec.ts`.

Current recorded results: **Vitest 15 files / 155 tests passing**; **Playwright 13 specs / 54 tests passing** against the production build and isolated PostgreSQL E2E database. See `docs/implementation-status.md` for exact command outputs, caveats, and limitations.

---

## Deployment

```mermaid
flowchart LR
    U["Users"] --> N["nginx reverse proxy<br/>TLS termination"]
    N --> A["Nova app container<br/>Node :3000 (HTTP + WS)"]
    A --> V[("PostgreSQL 17+<br/>named volume + uploads")]
    A -. optional .-> S3[("S3-compatible storage")]
    A -. optional .-> SMTP["SMTP provider"]
    A -. optional .-> LLM["AI providers"]
```

Docker and Docker Compose files (`Dockerfile`, `docker-compose.yml`) plus an nginx reverse-proxy configuration (`infrastructure/nginx/`) and a GitHub Actions CI pipeline (`.github/workflows/ci.yml`) are included. Full instructions — including the PostgreSQL 17+ stack, migrations, connection pool, and backups — are in [docs/deployment.md](docs/deployment.md), [docs/postgresql-migration.md](docs/postgresql-migration.md), and [docs/database-backup-recovery.md](docs/database-backup-recovery.md).

---

## Security model

```mermaid
flowchart TB
    P["Request"] --> RL["Rate limiting<br/>per IP / per user / per conn"]
    RL --> CT["Content-type & size validation"]
    CT --> CS["CSRF origin enforcement"]
    CS --> AU["Session authentication<br/>(hashed cookie token)"]
    AU --> POL["Policy check<br/>(membership · role · ownership)"]
    POL --> ZOD["Input validation (zod)"]
    ZOD --> SVC["Business logic"]
    SVC --> AUD["Audit log"]
    SVC --> HDR["Hardened response headers<br/>CSP · HSTS · nosniff · ..."]
```

- All authorization decisions live in `src/server/policies/*`.
- No E2EE is claimed; `EncryptionIdentity`/`DeviceKey` tables are reserved for a future subsystem and are not used. See [docs/security.md](docs/security.md).

---

## Documentation

| Document | Contents |
| --- | --- |
| [docs/architecture.md](docs/architecture.md) | System design, layers, real-time engine, AI orchestration, schema rationale |
| [docs/architecture-decisions.md](docs/architecture-decisions.md) | ADRs: single-origin server, auth, state split, AI guardrails, accessibility, SEO, dependency posture |
| [docs/product-roadmap.md](docs/product-roadmap.md) | Shipped themes, next follow-ups (virtualization, visual regression, Prisma 7), later scale-out items, explicit non-claims |
| [docs/implementation-status.md](docs/implementation-status.md) | Verified test/build/migration results, feature status matrix, known debt and limitations |
| [docs/security.md](docs/security.md) | Threat model, controls per OWASP area, honest E2EE status, AI security |
| [docs/api.md](docs/api.md) | REST + WebSocket API contracts |
| [docs/deployment.md](docs/deployment.md) | Local dev, Docker Compose PostgreSQL, VPS, managed hosting, env vars, CI, operations |
| [docs/postgresql-migration.md](docs/postgresql-migration.md) | PostgreSQL-only schema/index/query design, fail-fast env, legacy SQLite data migration record, benchmarks |
| [docs/database-backup-recovery.md](docs/database-backup-recovery.md) | `pg_dump`/`pg_restore` backups, encryption, retention, restore tests, off-site storage |
| [docs/limitations.md](docs/limitations.md) | Known limitations and unimplemented areas, stated honestly |
| [docs/telegram-feature-parity.md](docs/telegram-feature-parity.md) | Feature-by-feature Telegram parity matrix with status, gaps, DB/API/WS/UI/security/perf/tests/priority/dependencies and research-source limitation |
| [docs/screenshots/](docs/screenshots/) | Deterministic documentation screenshots (landing desktop/mobile, structured messages workspace, appearance/motion settings) |
