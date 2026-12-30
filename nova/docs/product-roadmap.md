# Nova — Product Roadmap

This roadmap is deliberately theme-based rather than date-promise-based. It
describes what exists today, what is being hardened next, and what is explicitly
deferred until it can be designed and tested properly. Verified status and test
evidence live in [`implementation-status.md`](./implementation-status.md); key
trade-offs are recorded in [`architecture-decisions.md`](./architecture-decisions.md).

## Product principles

1. **Truthful UI and docs.** No fabricated metrics, testimonials, E2EE badges, or
   simulated features. Unavailable capabilities are labelled as unavailable.
2. **Consent-first AI.** AI never sends messages implicitly, external processing
   requires explicit user consent, and every tool call is server-authorized.
3. **Security by policy, not by component.** Authorization lives in
   `src/server/policies/*`; the database is the source of truth; WebSocket events
   are an accelerator.
4. **Accessible, bilingual, fast by default.** WCAG 2.2 AA behaviour, English and
   Persian RTL/LTR, reduced-motion support, keyboard-complete flows, and
   performance budgets checked in CI.

## Now — shipped and verified in this phase

| Theme | Capability | Status |
| --- | --- | --- |
| Identity & trust | Public landing page with real capability copy and embedded login | Done |
| Workspace UX | Three-panel responsive shell, mobile chat switching, skip link, design tokens, light/dark/system themes | Done |
| Messaging UX | Optimistic send with retry/dismiss rollback, day grouping, cursor pagination with scroll anchoring and per-conversation restoration | Done |
| Organization | Chat folders (create/rename/delete, max 20), pin/archive/mute, pinned-first sorting, global search | Done |
| Bulk actions | Multi-select message delete and forward with bounded batches and per-item authorization | Done |
| Media | Upload progress/cancel/retry via XHR, image preview lightbox with zoom/download, document/audio rendering | Done |
| Contextual AI | Per-message and composer AI quick actions with explicit preview and Insert/Replace/Append/Copy only | Done |
| Reliability | Correlation IDs, structured HTTP logs, `/api/health/live`, `/api/health/ready`, graceful shutdown | Done |
| Security | Open-redirect-safe `next` handling, extension-derived upload MIME, migration drift validation, nodemailer 11 upgrade | Done |
| Discoverability | Root metadata/Open Graph/Twitter, `robots.txt`, `sitemap.xml`, noindex on `/app` | Done |
| Design & motion system | Centralized tokens (colors, surfaces, typography, spacing, radii, elevation, motion, z-index, breakpoints, variants); light/dark/system, accents, density, font size, chat backgrounds, per-conversation appearance; CSS variables | Done |
| Motion personalization | Full / Balanced (default unless OS reduced motion) / Minimal / No Animations / Follow System; independent enables/overrides for messaging, navigation, interface, decorative, media and AI; reduced-motion and hidden-tab pause; server sync; Animation Control Center in Settings → Appearance | Done |
| Rich messaging | Server-parsed safe rich-text entities (bold, italic, underline, strike, spoiler, code/pre, safe links) rendered without raw HTML; composer markup; edit re-parsing | Done |
| Structured messages | Polls (single/multiple/anonymous), quizzes with locked answers, author/admin close, shared collaborative checklists with progress, PostgreSQL models/migration, `POST /api/messages/:id` actions, WS `poll:updated`/`checklist:updated`, composer dialogs + cards | Done |
| Evidence | Documentation screenshots (`docs/screenshots/`) captured deterministically; parity matrix (`docs/telegram-feature-parity.md`) with explicit research limitation | Done |

## Next — highest-value follow-ups

1. **Virtualized message list.** Cursor pagination bounds loaded history (50
   messages per page) but the DOM still renders the loaded window. Add
   virtualization with variable-height measurement and preserve the existing
   scroll-anchoring and deep-link contracts.
2. **Visual-regression baseline.** Extend the existing deterministic screenshot
   capture (`tests/e2e/screenshots.spec.ts`, docs artifacts only) into a
   platform-stable pixel-baseline suite for landing, workspace, settings, AI
   panel, Persian RTL, light/dark themes, and mobile breakpoints. Also capture
   motion performance traces (`requestAnimationFrame`, long tasks) when adding
   the baseline.
3. **Automated accessibility and performance gates beyond the landing page.**
   Keep Lighthouse budgets for `/`, add keyboard/focus smoke tests for modals,
   context menus, and the lightbox, and measure INP/LCP on representative
   workspace flows.
4. **Larger upload pipeline tests.** Cover chunked/resumable uploads, deeper
   content sniffing, and an external scanner contract with failure and timeout
   cases. Current validation is magic-byte + extension derived MIME with an
   optional scanner boundary.
5. **Prisma 7 migration evaluation.** Move off Prisma 6 CLI transitive
   advisories (`deepmerge-ts`, `effect`) with a tested schema/migration plan.
   Confirm Docker runtime (`prisma migrate deploy`) and PostgreSQL 17+
   compatibility while upgrading.

## Later — scale and platform maturity

6. **Structured messaging follow-ups.** Forward polls/checklists with their
   nested relations, implement delete-for-me with a per-user visibility model,
   expose search filter controls (sender/type/date) in the client, and add an
   SSRF-hardened link-preview service. Refresh the Telegram parity matrix from
   the live required URLs once network access is available.

1. **Horizontal scale-out adapters.** Replace in-process rate limits, WebSocket
   fan-out, and scheduler coordination with documented Redis-backed adapters,
   then document multi-replica deployment and job workers.
2. **Web Push delivery.** The `PushSubscription` schema and opt-in UI hooks
   exist; service-worker + VAPID delivery is not implemented yet.
3. **PostgreSQL scale follow-ups.** PostgreSQL 17+ is the shipped database with a verified schema, indexes, migration and backup/restore tooling. Remaining production-scale evaluations: sequence/identity-based message write concurrency if advisory-lock serialization becomes a bottleneck, PgBouncer/pooler compatibility, and PostgreSQL `tsvector` full-text search with stemming/ranking.
4. **Account portability and enterprise controls.** OAuth providers, SCIM-like
   provisioning, richer retention/purge policies for soft-deleted data, and
   signed audit export.
5. **Voice/video calling.** Requires WebRTC/SFU, TURN, permissions, and a
   separate security review; the Calls view honestly reports that calling is
   not enabled.

## Explicitly not claimed or not planned without a dedicated design

- **End-to-end encryption (E2EE).** No Signal/MLS protocol integration exists.
  Messages are encrypted in transit and protected at rest by deployment controls,
  but the server can read content. E2EE must be designed, audited, and tested as
  its own subsystem before any claim is made. The UI says this explicitly.
- **Malware scanning as a shipped scanner.** The `MALWARE_SCAN_URL` boundary is
  implemented, but no scanner ships in the repository.
- **Fabricated analytics, benchmarks, or availability SLAs.** Measurements are
  reported only when actually run; see the status document for current evidence.
