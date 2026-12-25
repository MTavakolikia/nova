# Nova — Architecture Decision Records

Each decision records the context, the choice, the status, and the consequences
we accept. This file complements [`architecture.md`](./architecture.md), which
describes the current system structure.

---

## ADR-001 — Single-origin custom Node server for HTTP and WebSocket

**Status:** Accepted.

**Context.** The app needs pages, REST APIs, and a real-time WebSocket hub on the
same origin. Deployments may sit behind TLS-terminating proxies or a constrained
preview gateway where extra ports are not exposed.

**Decision.** Keep the custom `server.js` process serving Next.js pages/API
routes and the `ws` hub (`/ws`) on one port. Browser clients derive
`ws://`/`wss://` from the page origin.

**Consequences.**
- Simpler CSRF/origin rules and cookie handling; no cross-origin API surface.
- WebSocket support requires a long-lived Node process (serverless-only hosting
  is not a target for the hub).
- Horizontal scaling is blocked on replacing in-process rate-limit, presence,
  and scheduler state with Redis-backed adapters (documented boundary).

---

## ADR-002 — Prisma on PostgreSQL 17+ only (supersedes SQLite-first decision)

**Status:** Accepted (2026-12-25). Supersedes the earlier SQLite-first ADR.

**Context.** The original single-node prototype shipped SQLite (`file:` URLs).
Production concurrency, multiple application instances, native JSONB,
query-driven indexes, transactional guarantees, and standard backup/recovery
require a real client/server database.

**Decision.** Use Prisma ORM against **PostgreSQL 17+ as the only supported
database**. JSON model fields are native `jsonb` (`Prisma Json`). SQLite/file
URLs are rejected during runtime validation with no silent fallback. Migrations
are committed under `prisma/migrations/` with `migration_lock.toml` pinned to
`postgresql`; development uses `prisma migrate dev`, production uses
`prisma migrate deploy`, and `db push` is not exposed. The original SQLite data
was migrated once with an integrity-verified script, checked table-by-table,
and the source file was removed after a restore-verified PostgreSQL backup.

**Consequences.**
- Tests, E2E, and CI run against isolated PostgreSQL databases (`nova_test`,
  `nova_e2e`, `nova_shadow`), never against development data.
- Message ordering uses a transaction-allocated global `seq` serialized by a
  PostgreSQL transaction-scoped advisory lock; the unique constraint remains a
  safety net. Throughput is bounded by that serialization (measured in
  `docs/postgresql-migration.md`).
- Search is parameterized case-insensitive substring matching backed by
  `pg_trgm` GIN indexes; dedicated full-text ranking/stemming remains a future
  enhancement.
- Backups use `pg_dump`/`pg_restore` with SHA-256 manifests and optional
  AES-256-GCM encryption.

---

## ADR-003 — Custom session authentication, no E2EE claim

**Status:** Accepted.

**Decision.** Use Argon2id password hashing, opaque 256-bit session tokens
stored hashed, HttpOnly/SameSite cookies, optional TOTP 2FA with
AES-256-GCM-encrypted secrets, session rotation/revocation enforced on HTTP and
WebSocket. Do not implement or claim end-to-end encryption.

**Consequences.**
- Full control and auditability of auth flows without external identity
  infrastructure.
- Reserved `EncryptionIdentity`/`DeviceKey` tables are unused; any future E2EE
  must be an audited protocol integration, not an incremental toggle.
- The server can read message content for search, moderation, and AI tools;
  this is stated in the UI, README, security docs, and landing page.

---

## ADR-004 — Central API boundary with uniform errors and correlation IDs

**Status:** Accepted.

**Context.** Route handlers need consistent authentication, zod validation,
CSRF checks, rate limits, error envelopes, audit hooks, and request tracing.

**Decision.** All REST handlers use `withApi` (`src/server/security/api.ts`).
Mutations require JSON or multipart content types and same-origin checks.
Every request receives a correlation ID and emits a structured `http_request`
log with method, route, status, and duration. Errors use a uniform
`{ error: { code, message, details } }` shape.

**Consequences.**
- Thin handlers; authorization remains in `src/server/policies/*`.
- Structured logs are machine-friendly and never include message content,
  cookies, tokens, or provider keys.
- Client-side retries can rely on stable error codes rather than string
  matching.

---

## ADR-005 — Zustand for client state, TanStack Query for server state

**Status:** Accepted.

**Decision.** Keep session/theme/locale/realtime presence in Zustand stores.
Use TanStack Query for all server-derived data (conversations, messages,
folders, AI conversations). WebSocket events invalidate or patch Query cache
entries; the database remains the source of truth.

**Consequences.**
- Optimistic message sends and folder/conversation updates are explicit cache
  operations with rollback/retry paths.
- Components never treat socket delivery as persistence proof; E2E tests poll
  the database for persistence instead of assuming synchronous writes.
- Query keys are shared across workspace views, so mutations invalidate
  consistently.

---

## ADR-006 — Feature-based UI modules, accessible primitives, selective dependencies

**Status:** Accepted.

**Context.** The design brief calls for a premium, non-generic workspace,
accessible interactions, RTL/LTR support, and selective use of motion/UI
libraries without bundle bloat.

**Decision.** Organize UI by feature (`src/features/messaging`, `auth`,
`landing`, `admin`, etc.), with reusable primitives in `src/components/ui`.
Implement design tokens/themes in `globals.css`; use logical CSS properties for
RTL; honour `prefers-reduced-motion`; provide an accessible `Modal` primitive
(focus trap, Escape/backdrop close, focus restore). Do not add Magic UI or a
large component scaffold; rely on existing Radix primitives, Tailwind, and
small local components.

**Consequences.**
- Fewer dependencies and predictable bundle size; visual language stays
  product-specific.
- More local component code to maintain, covered by shared primitives and E2E
  selector contracts.
- Motion is purposeful and disabled when the user requests reduced motion.

---

## ADR-007 — Cursor pagination with scroll anchoring; virtualization deferred

**Status:** Accepted (revisit when message windows grow).

**Decision.** Load 50 messages per page with `before=<oldestSeq>` cursors,
preserve the scroll anchor when loading older history, and restore per-chat
scroll positions. Render the loaded window without a virtualization library.

**Consequences.**
- Memory and DOM size stay bounded for typical usage; no third-party
  virtualization dependency yet.
- Deep histories still benefit from virtualization, tracked in the product
  roadmap as the top UX follow-up.

---

## ADR-008 — Folders and bulk message actions as dedicated bounded endpoints

**Status:** Accepted.

**Decision.** Add `/api/folders` (list/create, max 20 folders per user) and
`/api/folders/:id` (rename/delete, owner-only; deletion clears member folder
references). Assign folders through conversation member settings with ownership
validation. Add `/api/messages/bulk` for delete (max 50 ids) and forward (max 10
target conversations), returning per-item failures for partial authorization
without leaking unauthorized message existence.

**Consequences.**
- Folder ownership is enforced server-side; another user's folder cannot be
  referenced.
- Bulk delete is partial-failure tolerant; bulk forward re-checks message access
  and target membership server-side.
- Audit events record folder and bulk actions.

---

## ADR-009 — Provider-agnostic AI with explicit consent and untrusted tool data

**Status:** Accepted.

**Decision.** Keep a single adapter interface (`chat()` async generator) with
registry-built providers (`zai`, OpenAI-compatible, Anthropic). Require
`UserAISettings.providerConsent` before external processing. Allowlist bounded
tools, re-verify membership server-side on every tool call, wrap retrieved/tool
content in `<<<DATA>>>` markers, record executions and token usage, and never
let AI send messages. Prefer an explicitly configured provider over the built-in
managed gateway when no provider key is chosen.

**Consequences.**
- New providers can be added without touching UI or orchestration.
- Contextual quick actions return previews and require explicit user insertion
  into the draft; nothing is sent implicitly.
- Quota, retention, and consent settings remain user-visible and auditable.

---

## ADR-010 — Upload MIME hardening and progress UX

**Status:** Accepted.

**Decision.** Treat client `File.type` as untrusted. Validate extension against
an allowlist, validate magic bytes, derive stored MIME type from the extension
server-side, use unpredictable storage keys, keep objects private behind
authorized file endpoints, and cap uploads at 50 MB. On the client, use XHR to
expose upload progress, support cancellation via `AbortController`, and keep
retry state visible. Open image previews in an accessible lightbox with
zoom/download controls.

**Consequences.**
- Stored metadata cannot be spoofed through a forged multipart MIME type.
- Users get progress and cancellation instead of an opaque spinner.
- Video/audio files are accepted and downloadable; inline video playback is not
  a current UI feature.

---

## ADR-011 — Operational endpoints, structured logs, and graceful shutdown

**Status:** Accepted.

**Decision.** Expose `/api/health` (detailed safe status), `/api/health/live`
(process liveness, no dependencies), and `/api/health/ready` (database
readiness, `503` when unreachable, no-store caching). Emit structured logs with
request correlation IDs. On `SIGTERM`/`SIGINT`/fatal errors, close WebSocket
clients, stop accepting new connections, cap draining at a timeout, and close
the Prisma client. Document the horizontal-scaling path rather than adding
unnecessary infrastructure now.

**Consequences.**
- Load balancers and orchestrators can distinguish liveness from readiness.
- In-process scheduler and rate limits remain single-instance boundaries until
  Redis adapters are implemented.

---

## ADR-012 — Dependency posture: nodemailer 11; Prisma 6 advisories tracked

**Status:** Accepted with follow-up.

**Context.** `npm audit --omit=dev --audit-level=high` initially reported five
high advisories in nodemailer, plus transitive advisories in Prisma CLI tooling
(`deepmerge-ts`, `effect`).

**Decision.** Upgrade nodemailer to `^11.1.0` (verified with the E2E local SMTP
sink and full flows). Do not force a Prisma 7 major upgrade in this phase;
document the remaining four high advisories in Prisma 6 CLI/config tooling and
have CI fail only on critical runtime advisories while printing high findings.
Schedule the Prisma 7 evaluation in the roadmap.

**Consequences.**
- Runtime email transport is on the patched major version.
- The known advisories are in CLI/config packages not executed on request paths;
  they still need a planned major upgrade and revalidation.

---

## ADR-013 — Public landing, SEO metadata, and noindex workspace

**Status:** Accepted.

**Decision.** Serve a truthful bilingual landing page with an embedded login at
`/` for anonymous visitors (HTTP 200). Keep root metadata indexable with Open
Graph/Twitter tags and `metadataBase` from `NEXT_PUBLIC_APP_URL`. Add
`robots.ts` and `sitemap.ts`. Mark `/app` with `robots: { index: false, follow:
false }`. Tighten CSP `img-src` to same-origin/blob/data because no external
image hosts are used.

**Consequences.**
- Search engines index public product information, not private workspaces.
- Embedded login avoids duplicate `h1` headings and preserves existing auth
  selector contracts.
- External image hosts would require an explicit CSP review before use.
