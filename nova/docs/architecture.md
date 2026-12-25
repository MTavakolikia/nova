# Nova — Architecture

## 1. System overview

```
┌────────────────────────────────────────────────────────────────────┐
│                      Single origin :3000                            │
│                                                                    │
│  ┌──────────────┐   ┌──────────────────────┐   ┌───────────────┐  │
│  │ Browser SPA  │   │  Custom Node server  │   │  Background   │  │
│  │ (Next.js App │──▶│  server.js           │◀──│ scheduler     │  │
│  │  Router)     │   │  ├─ Next handler     │   │ POST /api/    │  │
│  │  ws client   │◀─▶│  └─ ws hub (/ws)     │   │ jobs/tick     │  │
│  └──────┬───────┘   └──────────┬───────────┘   └───────┬───────┘  │
│         │                      │                       │          │
│  ┌──────▼──────────────────────▼───────────────────────▼───────┐  │
│  │                    Application layers                        │  │
│  │  Route handlers (withApi) → Services → Policies → Prisma    │  │
│  │  AI orchestrator → Provider adapters (zai/openai/anthropic)  │  │
│  │  Storage driver (local | s3 boundary)                        │  │
│  └──────────────────────────────────┬──────────────────────────┘  │
└─────────────────────────────────────┼─────────────────────────────┘
                          ┌───────────┴────────────┐
                          │  PostgreSQL 17+        │
                          │  (only database)│
                          └────────────────────────┘
```

Key property: **everything is served from one port and one origin** — pages, REST APIs, and WebSocket. The client derives the WS address from the page origin (`wss:` when the page is `https:`), which keeps deployments behind TLS-terminating proxies simple.

## 2. Layers

| Layer | Location | Responsibility |
| --- | --- | --- |
| UI | `src/features/*`, `src/app/*` | React components; no business logic; state via Zustand (session/realtime) and TanStack Query (server state) |
| API | `src/app/api/**/route.ts` | Transport, validation, rate limits, auth extraction — all through `withApi` |
| Services | `src/server/services/*` | Business logic: messaging, conversations, AI orchestration |
| Policies | `src/server/policies/*` | The single source of truth for authorization decisions |
| Infrastructure | `src/server/{storage,ai/providers}`, `server/ws/*` | Prisma, storage drivers, WS hub, provider adapters |
| Cross-cutting | `src/server/security/*`, `src/server/audit.ts` | Rate limiting, crypto, API hardening, audit log |

Business logic never lives in components. Route handlers are thin: `withApi` does the request hardening, then delegates to a service. Services enforce policy through the policy module — they never query membership tables directly for decisions.

## 3. Real-time engine

**Location:** `server/ws/hub.mjs` (plain ESM — runs outside Next's compiler) + `server.js`.

- **Auth:** every upgrade request is authenticated by hashing the session cookie and looking it up (revocation is honored). Unauthenticated sockets get `4001 unauthorized`.
- **Connection registry:** `userId → Set<WebSocket>` with a configurable per-user connection cap (multi-device support).
- **Rooms:** clients `subscribe` to conversation rooms; subscription is granted only after a server-side membership check. Room subscriptions are tracked client-side and re-established automatically after reconnect.
- **Events in:** `heartbeat`, `subscribe`/`unsubscribe`, `typing`, `read` (up-to-seq), `delivered` (message ids).
- **Events out:** `message:new`, `message:updated`, `message:deleted`, `message:reactions`, `receipts` (delivered/read), `presence`, `typing`, `notification`, `conversation:updated`.
- **Fan-out patterns:** `publishToUser` (all devices of one user), `publishToConversation` (room subscribers), `publishToMembers` (DB member list → every device). Route handlers publish best-effort through a `globalThis` bridge (`src/server/realtime.ts`); **the database is the source of truth** — WS is a delivery accelerator, never the only copy.
- **Rate limiting:** per-connection token bucket (40 burst / 8 per second refill).
- **Liveness:** server pings every 30 s and terminates half-open sockets.
- **Reconnect:** client-side exponential backoff with jitter (1 s → 30 s cap) with full room re-subscription and read-position catch-up.
- **Scale-out path:** the hub is the in-process equivalent of Redis Pub/Sub. For multi-instance deployments, publishes fan out through Redis (documented in `docs/deployment.md`); the interfaces (`publishToUser/Members/Conversation`) do not change.

**Delivery semantics.** Successful WS transmission is never treated as proof of delivery. Explicit states live in the DB:
- `delivered` receipts: receiving clients ACK `message:new` events (`delivered` event → `MessageDeliveryReceipt`).
- `read` receipts: clients send `read` with the highest seq seen → `MessageReadReceipt` + fan-out to senders.
- Ordering uses a server-allocated global `seq` (allocated inside the message-creation transaction) — stable ordering, cursor pagination, and read-position tracking all build on it.

## 4. Background jobs

Next route handlers cannot own long-lived timers across restarts, so `server.js` periodically POSTs `/api/jobs/tick` with `Authorization: Bearer $CRON_SECRET` every `SCHEDULER_INTERVAL_MS` (default 60 s) when `CRON_SECRET` is configured and `ENABLE_INTERNAL_SCHEDULER` is not `"false"`. An external scheduler can call the same endpoint instead. The tick:
1. publishes due scheduled messages (atomic claim so concurrent ticks cannot double-publish),
2. delivers due AI-created reminders to the notification feed and clears their `reminderAt`,
3. expires stale verification tokens and purges expired AI conversations/messages per user retention settings.

## 5. AI orchestration

**Adapters** (`src/server/ai/providers/`): every provider implements one async-generator interface (`chat(request) → stream events`). Three adapter families:
- `openai-compatible.ts` — OpenAI, OpenRouter, Google Gemini's OpenAI-compatible endpoint, any custom base URL (function calling via the standard tool protocol).
- `anthropic.ts` — Messages API with `tool_use`/`tool_result` mapping.
- `zai.ts` — the built-in managed provider (no key required; makes the assistant functional out of the box). The SDK's raw SSE stream is parsed in the adapter; if streaming is unavailable it falls back to a single completion delivered in chunks so the client protocol stays identical.

**Registry** (`registry.ts`): adapters are constructed only when their API key is present in server env. `publicModelCatalog()` returns a credential-free model list to the client.

**Chat flow** (`chat.ts`): persist user message → build context (last 24 messages of the **AI conversation only**) → stream from the provider → bounded tool loop (max 3 iterations) → persist assistant message + usage row.

**Security invariants:**
- Messenger content reaches the provider exclusively through explicitly invoked tools that re-verify the caller's membership server-side. AI has no implicit access to any conversation.
- Tool arguments are zod-validated; executions are recorded in `AIExecution` with status (`RUNNING/SUCCEEDED/FAILED/DENIED/TIMEOUT`); every tool has a 20 s timeout and cannot perform irreversible actions.
- Conversation/tool/file content is passed inside `<<<DATA>>>` markers with system-prompt rules treating it as untrusted data (prompt-injection defense-in-depth).
- Quotas: `enforceDailyQuota` blocks requests beyond the user's daily token limit; every request records `AIUsage` (provider, model, tokens, cost estimate).

## 6. Database design

**Location:** `prisma/schema.prisma` (PostgreSQL 17+ only; SQLite/file URLs are rejected at startup). Entity groups:

- **Identity:** `User`, `Session` (hashed opaque tokens), `Device`, `VerificationToken`, `TwoFactorSecret` (AES-256-GCM), `EncryptionIdentity`/`DeviceKey` (reserved — see security doc)
- **Conversations:** `Conversation` (PRIVATE/GROUP/CHANNEL/SAVED), `ConversationMember` (role + per-user settings), `Message` (global `seq`, reply/forward graph), `MessageAttachment`, `MessageReaction`, `MessageReadReceipt`, `MessageDeliveryReceipt`, `MessageEdit`, `MessageDraft`, `GroupInvitation`
- **Social:** `Contact`, `BlockedUser`, `ChatFolder`, `Notification`, `PushSubscription`
- **Files:** `FileAsset` (unpredictable storage keys, checksum, scan status)
- **AI:** `AIProvider`, `AIModel`, `AIConversation`, `AIMessage`, `AIUsage`, `AIExecution`, `UserAISettings`
- **Governance:** `AuditLog`, `Report`, `Subscription` (billing-ready)

Design decisions:
- Per-user conversation state (muted/pinned/archived/folder/lastReadSeq) lives on `ConversationMember`, not on the message stream — no derived-data duplication.
- **Infrastructure** is PostgreSQL-only: Prisma ORM against PostgreSQL 17+ with native `jsonb` columns, one `PrismaClient` per process (hot-reload safe via `globalThis`), bounded pool/timeouts from env, and fail-fast startup validation.
- Message ordering uses one globally allocated `seq`: `sendMessage` allocates the next value inside a transaction under `pg_advisory_xact_lock(734213004, 101)` so concurrent writers and multiple app instances cannot collide; the unique constraint is a second safety net. The lock releases on commit/rollback. Cursor pagination keys on `(conversationId, seq)`.
- Read/delivery receipts are relation tables with composite keys — idempotent via unique constraints.
- JSON columns (settings, privacy, notification prefs, payloads, AI tool metadata) are PostgreSQL `jsonb` (`Prisma Json`), always read/written through zod-validated helpers; nullable JSON is cleared with `Prisma.DbNull`.
- Soft deletion: users and messages (`deletedAt`); conversations on owner-leave with no successors.
- Query-driven indexes cover hot paths: `(conversationId, seq)` for history cursor pagination, `(userId, leftAt, archived)` for membership lookups, `(userId, deletedAt, updatedAt)` for AI history, `(userId, createdAt)` for usage, `(userId, readAt, createdAt)` for notifications, trigram GIN indexes for case-insensitive substring search (`Message.content`, user/file names), and a partial GIN index on `Notification.dataJson` (`WHERE "readAt" IS NULL`) for JSONB reminder checks. Plans were inspected with `EXPLAIN (ANALYZE, BUFFERS)`; measured results are in `docs/postgresql-migration.md`.

## 7. Frontend architecture

- **State:** Zustand stores for session/locale/theme (`session-store`) and realtime presence/typing (`realtime-store`); TanStack Query caches all server state with query-key invalidation driven by WS events.
- **WS client:** a singleton manager (`src/hooks/use-ws.ts`) shared across components — reconnect/backoff/jitter, heartbeats, room re-subscription, delivery ACKs; components subscribe via `useWsEvents`.
- **i18n:** dictionary-based (`src/lib/i18n`), en/fa parity enforced by a unit test; locale is stored in a cookie and applied pre-paint to avoid FOUC; RTL flips via `dir` attribute with logical CSS properties throughout.
- **Theming:** CSS custom properties with a `.dark` override; Tailwind v4 `@theme` tokens for brand colors.
- **Markdown:** AI responses render through `react-markdown` + `remark-gfm` (no raw HTML — XSS-safe). Message bodies render as plain text with preserved whitespace; code blocks are detected and rendered without HTML interpretation.

## 8. Engineering decisions & assumptions

1. **Custom session auth instead of Auth.js.** The app owns its session lifecycle (verification, reset, TOTP, rotation, revocation, device management) with Argon2id hashing and hashed opaque tokens. A self-contained implementation avoids external auth-service coupling while keeping full auditability. See docs/security.md for the controls; swapping in Auth.js later is isolated to the `src/server/auth` module.
2. **Single Node process serves HTTP + WS.** Matches the sandbox gateway (only port 3000) and removes CORS/multi-port complexity. The WS hub is cleanly separable if a dedicated service is preferred later.
3. **In-memory adapters for rate limits/jobs** with Redis-shaped interfaces. Single-instance only — enforced by documentation and the deployment guide. PostgreSQL supports multiple API instances for transactional correctness, but presence/rate-limit state stays per process until Redis adapters exist.
4. **`seq` allocation inside a transaction** under a PostgreSQL transaction-scoped advisory lock rather than an auto-increment column; ordering is global across concurrent writers and lock lifetimes are tied to commit/rollback.
5. **Notification previews** are minimized (no private-message content in non-private titles, "You have a new message" for DMs) to reduce sensitive-data exposure in notification surfaces.
