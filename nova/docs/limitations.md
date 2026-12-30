# Nova — Known limitations

Stated honestly, as required by the project's own engineering rules. Everything listed here is either not implemented or implemented only as a documented integration boundary.

## Not implemented (honest gaps)

1. **End-to-end encryption — NOT implemented.** The application encrypts traffic in transit (HTTPS/WSS) and stores data with server-side protections, but the **server can read message content**. Reserved schema tables (`EncryptionIdentity`, `DeviceKey`) exist but no code uses them. No Signal/MLS integration. The UI states this explicitly.

2. **Voice & video calls — NOT implemented.** The nav includes a Calls section that reports "Voice and video calls are not enabled in this deployment." No WebRTC, STUN/TURN, or media infrastructure exists. No simulated call UI is presented as functional.

3. **SMTP — implemented via nodemailer, unconfigured locally.** Without `SMTP_HOST`, development prints verification/reset links to the server log and production refuses to fake delivery (sends fail loudly). Configure `SMTP_HOST`/port/credentials for real mail.

4. **S3 storage — implemented (SigV4, path-style).** `STORAGE_DRIVER=s3` uses the built-in S3-compatible driver (`putObject/getObject/objectExists/deleteObject`); files are always served through the authenticated download endpoint. Configure the bucket and keys as documented in `docs/deployment.md` section 8.

5. **Redis — boundary only.** Rate limits, presence fan-out, and job state are in-process (single-instance only). Multi-instance deployments must implement the documented Redis adapters before scaling out.

6. **Malware scanning — structural checks only.** Magic-byte signature validation and extension checks run in-process; the `MALWARE_SCAN_URL` integration posts files to an external scanner and requires a clean verdict, but no scanner ships with the repo.

7. **Rich formatting and structured messages — partially complete.** Server-parsed rich text entities (bold, italic, underline, strikethrough, spoiler, inline/fenced code, safe http/https/mailto links auto-linked from Markdown or bare URLs) are persisted in `Message.entitiesJson` and rendered through React nodes with no raw HTML injection. Polls, quizzes and collaborative checklists are implemented end-to-end (PostgreSQL tables, APIs, WS updates, composer and card UI, tests). Still missing: web **link previews** (deliberately no untrusted URL fetching yet — would need an SSRF-hardened metadata fetcher), mention entities, stickers/GIFs, location/venue/live-location cards, and contact cards. Deleting for me is not supported (`400`); forwarding a poll/checklist copies the message but not its nested poll/checklist state. **E2EE secret chats are not implemented.**

8. **Push notifications.** In-app notifications and browser notifications (Notification API, content hidden when enabled) work; Web Push (service worker + VAPID) has schema (`PushSubscription`) but no delivery implementation.

9. **BullMQ.** Background jobs are handled by the idempotent `POST /api/jobs/tick` endpoint, which `server.js` calls in-process every minute when `CRON_SECRET` is set (or an external scheduler can call it). Redis/BullMQ workers are not wired; the handlers are written so a BullMQ worker can adopt them unchanged.

10. **OAuth sign-in.** The spec lists OAuth support; the implementation covers email+password, verification, reset, 2FA, sessions, and devices. OAuth providers (state + PKCE) are an integration task in `src/server/auth`.

11. **E2EE-adjacent features.** Because E2EE is not implemented, "AI processing of encrypted conversations" consent flows and encrypted search do not exist. AI processing of message content is server-side and covered by the plain tool-authorization model.

12. **Search relevance on PostgreSQL.** Message search uses parameterized case-insensitive substring matching (`ILIKE` backed by `pg_trgm` GIN indexes) over the caller's conversation scope. Persian text search works without stemming, ranking, or normalization; a `tsvector`/full-text search layer is a future enhancement, not implemented.

13. **Message list virtualization.** Cursor pagination bounds memory, but the DOM renders the loaded window (50 messages per page) without a virtualization library — fine for the target scale, a future optimization at scale. Folders (max 20), pinned/archived chats, multi-select bulk delete/forward, upload progress/cancel/retry, image lightbox zoom/download, and contextual AI previews with explicit insertion are implemented (`docs/implementation-status.md`).

14. **Group E2EE/MLS, calling quality metrics, group call UI** — same as (1)/(2).

15. **Rate limiting is per-instance.** Restarting the server resets buckets; the test suite and docs call this out. Not a bug — a property of the in-memory adapter.

## Deliberate design decisions that may differ from the prompt

- **Custom session auth** instead of Better Auth/Auth.js (rationale in `docs/architecture.md` §8). All requested features (verification, reset, 2FA, rotation, revocation, device management) are implemented.
- **Prompt asked for "latest stable" Next.js with shadcn/ui;** the shipped UI uses Tailwind + Radix-primitive-style hand-rolled components with shadcn conventions (class-variance-authority utilities were dropped in favor of a smaller `cn()` + CSS variables) to keep the bundle lean and avoid a heavy component scaffold in a single-pass build.
- **Built-in managed AI provider** ships enabled so the assistant works with zero configuration; disable by not exposing it in the registry if policy requires.

## Additional limitations after the motion and rich-messaging increments

- **Structured messages:** Polls, quizzes and collaborative checklists are implemented and tested, including server-side authorization and WS updates. Forwarding a poll/checklist copies the message row/content but not the nested poll/checklist relations or votes. Scheduled publication includes the structured relations. Delete-for-me remains unsupported.
- **Motion engine scope:** Animation Control Center modes and category/feature overrides are verified for messaging, navigation, interface, decorative, media and AI categories. Decorative heavier effects are intentionally absent on workspace screens; there are no Magic UI or Lottie dependencies. Measurements are preference/precedence unit tests, computed-style E2E checks and hidden-tab pause checks; no profiler trace was recorded.
- **Visual regression:** `tests/e2e/screenshots.spec.ts` captures deterministic documentation screenshots under `docs/screenshots/`; it is not a pixel-baseline diff suite.
- **Telegram parity research:** The required Telegram URLs were unreachable from this environment; the matrix in `docs/telegram-feature-parity.md` states this limitation and relies on documented general knowledge plus repository inspection.
- **Still missing advanced messenger features:** topics/threads, channel comments, communities UI, stories experience, WebRTC calls/voice chats, bots/mini-apps, Web Push delivery, OAuth, Redis multi-replica adapters and full-text search ranking.
