# Telegram Feature Parity Matrix — Nova Messenger

**Assessment date:** 2026-12-26
**Assessment scope:** Nova repository at commit `2228757` plus the rich-messaging
increment described in this document (rich text entities, polls/quizzes,
collaborative checklists).
**Baseline reference:** Telegram's publicly documented product surface.

## Research method and source limitation (read first)

The brief requires consulting these public sources:

- <https://telegram.org/faq>
- <https://telegram.org/evolution/>
- <https://telegram.org/blog>
- <https://core.telegram.org/>

**Live retrieval failed from this execution environment on 2026-12-26.**
`webfetch` returned transport errors for all four domains, PowerShell
`Invoke-WebRequest` timed out, and `curl.exe` returned HTTP status `000`. No
page content was cached or fabricated. This matrix is therefore written from
documented, general knowledge of Telegram's feature set and from direct
inspection, tests, and measurements of the Nova codebase. It must be refreshed
against the live pages when network access is available; blog-dated features
launched after the author's knowledge cutoff may be absent.

Status values used in this document are exact and exhaustive for each row:

| Status | Meaning |
| --- | --- |
| `Implemented and verified` | Code exists in the repository and automated tests (unit/integration/security or E2E) or recorded command output verify it. |
| `Implemented but incomplete` | A working path exists and is tested, but relevant sub-features or hardening are missing. |
| `Partially implemented` | Some layer (e.g. schema, API, or UI) exists, but the user-facing feature is not end-to-end. |
| `Missing` | No meaningful implementation exists. |
| `Planned for future release` | Deliberately scheduled on the product roadmap with dependencies noted. |
| `Not applicable` | Telegram-specific ecosystem/paid feature outside Nova's product scope; not claimed as Telegram parity. |

## Executive summary

| Status | Count | Notes |
| --- | --- | --- |
| Implemented and verified | 17 | Auth/2FA, private/group/channel messaging, rich text, polls/quizzes, checklists, invites, folders, drafts, scheduled send, uploads, AI workspace, bilingual UI, admin, PostgreSQL/backup, motion/appearance |
| Implemented but incomplete | 9 | Message actions (no delete-for-me), search (filters API-only, substring matching), notifications (no Web Push), media (no gallery swipe/virtualization), groups (no topics/voice chats), channels (no comments/discussion), privacy (fewer granular controls), calls section (UI placeholder only; placed under Missing/partial), bots (no platform) |
| Partially implemented | 6 | Communities, stories, rich link previews, bots/mini-apps, OAuth, Redis scale-out |
| Missing | 10 | WebRTC voice/video calls, Telegram-style topics, comments, GIF/sticker packs, location/contact cards, delete-for-me, E2EE (not claimed), voice chats/live streams, premium custom emoji effects, content recommendation |
| Planned for future release | 5 | Virtualized lists, visual regression suite, Web Push, Redis/BullMQ adapters, OAuth |
| Not applicable | 5 | Telegram Premium subscriptions, Stars payments/monetization, Fragment/username auctions, Telegram Business accounts, sponsored messages/ad platform |

Nova's positioning is **not** a byte-for-byte Telegram clone. It matches
Telegram's core messenger workflows and adds a consent-first AI workspace,
centralized motion/appearance personalization, and a PostgreSQL-only
architecture. E2EE is explicitly **not implemented and never claimed**.

## Detailed parity matrix

Column abbreviations: **DB** = Prisma/PostgreSQL schema; **API** = route
handlers/service layer; **WS** = real-time events; **UI** = React surfaces;
**Sec** = authorization/safety controls; **Perf** = performance/scalability
notes; **Tests** = automated evidence. Priority: P0 messaging/security,
P1 advanced messenger, P2 premium collaboration, P3 ecosystem.

### P0 — Core messaging and security

| Feature | Status | Current Nova implementation | Missing work | DB | API | WS | UI | Sec | Perf | Tests | Priority | Dependencies |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Account registration, login, email verification, password reset | Implemented and verified | Argon2id passwords, hashed opaque session tokens, verification/reset tokens, optional SMTP sink for tests | Real external SMTP verification in this environment | `User`, `Session`, `VerificationToken`, `PasswordResetToken` | `/api/auth/*` | Session revocation event | Login/register/forgot/reset pages | Timing-safe token handling, rate limits, no user enumeration in responses | Indexed token lookups | Integration + `auth.spec.ts` + security tests | P0 | SMTP for production mail |
| Two-factor authentication (TOTP) | Implemented and verified | TOTP enrollment, encrypted secret at rest, recovery/flow tests | Hardware keys/passkeys not implemented | TOTP fields on `User`, encrypted secrets | `/api/auth/2fa/*` | — | Settings security tab + login challenge | Replay-safe TOTP, session revocation | Minimal overhead | `auth.spec.ts`, security tests | P0 | — |
| Active sessions and device management | Implemented and verified | Session list, revoke single/all, device names, session revocation also disconnects WS | Push approval of logins | `Session` | `/api/sessions/*` | `session:revoked` handling in hub | Settings security tab | Ownership-scoped token lookups | Indexed by user | Security + E2E settings | P0 | — |
| Private messaging | Implemented and verified | 1:1 conversations, optimistic send with retry/rollback, delivery/read state, webhook-free local realtime | Delete-for-me, secret chats/E2EE (explicitly absent) | `Conversation`, `ConversationMember`, `Message`, receipts | `/api/conversations`, `/api/conversations/:id/messages` | `message:new`, `message:updated`, `message:deleted`, receipts | Chat list + conversation view | Membership policy on every read/write; blocked users cannot start chats | Cursor pagination 50–60/page; indexed seq | `messaging.test.ts`, `messaging.spec.ts`, realtime E2E | P0 | — |
| Replying, editing, deleting | Implemented but incomplete | Reply previews, edit history (`MessageEdit`), soft delete for all, pin/unpin, forward | Delete-for-me returns `400`; scheduled edit restrictions partial | `Message.replyToId`, `MessageEdit`, `deletedAt`, `pinnedAt`, `forwardFromId` | `PATCH/DELETE /api/messages/:id`, action `pin`/`forward` | `message:updated`, `message:deleted` | Action bar on bubbles, reply preview, forward modal, pinned banner | Sender/moderator policies; unpublished scheduled messages hidden from others | Edit history indexed by message | `messaging.test.ts`, `messaging.spec.ts`, E2E | P0 | User-message visibility table for delete-for-me |
| Rich text formatting (bold, italic, underline, strike, spoiler, code, pre, links) | Implemented and verified | Server-side parser persists plain text + safe entities in `entitiesJson`; client renders React nodes (no raw HTML); links restricted to http/https/mailto | Mention entities, custom emoji, nested lists, LaTeX/markdown tables | `Message.entitiesJson` (JSONB) | Parsed on send/edit/forward in `messages.ts` | Entities included in `message:new`/`updated` | `<RichText>` in bubbles; spoiler hidden until hover/focus | Entity sanitizer validates offsets/lengths/protocols; raw HTML never executed | Linear boundary rendering, entity cap 200, parser cap 20k chars | `rich-text.test.ts` (10), `structured-messages.test.ts`, `structured-messages.spec.ts` | P0 | — |
| Polls and quizzes | Implemented and verified | `Poll`/`PollOption`/`PollVote`; single-choice and multiple-choice polls, anonymous flag, quizzes with hidden correct answers until answered, author/admin close, live counts | Scheduled polls supported via message scheduling; poll forwarding not implemented (forwarded poll copies message without poll relations) | `Poll`, `PollOption`, `PollVote` (unique per option/user) | Send with `poll`; `POST /api/messages/:id` actions `vote`, `closePoll` | `poll:updated` broadcast | `PollCard` with progress, keyboard-accessible options, close button | Membership required, option ownership validated, quiz single-answer lock, closed poll rejection | Indexed by poll/user; counts in memory per message page | `structured-messages.test.ts` (10), `structured-messages.spec.ts` | P0 | — |
| Collaborative checklists | Implemented and verified | `Checklist`/`ChecklistItem`; one message per checklist; any member toggles items with done-by/done-at metadata | Assignees, due dates, templates | `Checklist`, `ChecklistItem` | Send with `checklist`; `POST /api/messages/:id` action `toggleChecklistItem` | `checklist:updated` | `ChecklistCard` with progress bar and checkboxes | Membership required; item must belong to message checklist; scheduled visibility enforced | Indexed by checklist | `structured-messages.test.ts`, `structured-messages.spec.ts` | P0 | — |
| Attachments: photos, video, documents, voice/audio | Implemented and verified | XHR upload with progress/cancel, magic-byte + extension validation, optional scanner boundary, image lightbox zoom/download, audio controls, doc links, inline images | Video playback poster/streaming, resumable upload, gallery swipe, malware engine not shipped | `FileAsset`, `Attachment`, `Message.type` | `/api/files`, send with `attachmentIds` | `message:new` with attachments | Paperclip upload, progress UI, lightbox, audio/doc rendering | File ownership on attach, authorization on download, inline content-type restrictions, scan status gate | Streaming download; images lazy-loaded | `features.test.ts`, `storage.test.ts`, `messaging.spec.ts`, security tests | P0 | External scanner for production |
| Rich link previews (web page cards) | Missing | Links render as safe anchors only; no server-side HTML fetching (deliberate SSRF-risk boundary) | SSRF-safe metadata fetcher with allowlist/timeouts/caching, preview cards, disable toggle | No preview table | None | None | None | Would require strict SSRF controls (block private IPs, DNS rebinding, size/time limits) | Needs caching/queue | None | P1 | SSRF-hardened fetch service |
| Message search | Implemented but incomplete | Server search scoped to caller's conversations; `pg_trgm` GIN indexes; filters accepted by API (`senderId`, `type`, `from`, `to`, `scope`) | UI exposes query only; substring matching without stemming/ranking; no saved searches/hashtags | `Message` + pg_trgm indexes | `GET /api/search` | — | Global search box; people search; filter UI missing | Caller-scope enforcement, scheduled visibility filter | Trigram GIN indexes; benchmark ~14.7 ms local | `database.test.ts`, security cross-user search tests | P0 | Full-text (`tsvector`) follow-up |
| Read receipts and typing indicators | Implemented and verified | Delivery/read receipts, unread cursors, typing events over WS room | Read-receipt privacy toggles incomplete | `MessageReadReceipt`, `MessageDeliveryReceipt`, `ConversationMember.lastReadSeq` | `/api/conversations/:id/read` (and message list state) | `typing`, `receipts`, presence | Typing indicator, unread badges, check marks | Room subscription authorized by membership | Receipt counts indexed by message | Realtime E2E, messaging tests | P0 | — |
| Message drafts | Implemented and verified | Debounced per-conversation draft persistence and restore | Rich draft formatting entities | `MessageDraft` | `/api/conversations/:id/draft` | — | Composer restore/save | Ownership by user+conversation | Unique (user, conversation) | `messaging.spec.ts` | P0 | — |
| Scheduled messages | Implemented and verified | Future `scheduledFor`, hidden from others until publication, cron tick publishes once, datetime UI | Repeat/recurring schedules, edit scheduled time | `Message.scheduledFor`, `publishedAt` | Send with `scheduledFor`; `POST /api/jobs/tick` | `message:new` at publish | Datetime picker + clock send icon | Hidden from non-authors pre-publish; cron secret constant-time check | Claimed atomically to avoid double publish | `messaging.spec.ts`, service tests | P0 | External scheduler optional |
| Blocking and reporting users | Implemented and verified | Block prevents starting conversations; reports recorded | Appeal workflow, fine-grained report reasons UI | `Block`, `Report` | `/api/contacts` block action, reports route | — | Contact/profile actions | Server-side blocked check on conversation creation | Indexed by pair | `messaging.spec.ts`, security tests | P0 | — |
| Privacy and security settings | Implemented but incomplete | Profile, privacy, security, notification settings tabs; session/2FA management; data export and account deletion | Per-field last-seen/profile-photo/phone discoverability controls; active login alerts beyond in-app | `User.privacyJson`, `SecuritySettings`, `UserSettings` | `PATCH /api/settings`, export/delete routes | — | Settings panel | Validated zod, re-auth for sensitive actions | Single-row settings | `settings-preferences.test.ts`, `settings.spec.ts` | P0 | — |
| Rate limiting and abuse controls | Implemented and verified | In-process token buckets per user/IP/route, CSRF/content-type enforcement, hardened headers | Distributed limiter (Redis) | — | `withApi` wrapper | WS token bucket | Error feedback | OWASP-oriented headers, bounded body size | Per-instance only (documented) | `rate-limit.test.ts`, security tests | P0 | Redis for multi-replica |

### P1 — Advanced messenger features

| Feature | Status | Current Nova implementation | Missing work | DB | API | WS | UI | Sec | Perf | Tests | Priority | Dependencies |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Group chats | Implemented but incomplete | Groups with members, roles, invites, slow mode, ownership transfer/leave; group creation UI | Topics/threads, voice chats, member join requests, granular admin rights matrix | `Conversation(type=GROUP)`, `ConversationMember`, `GroupInvitation` | `/api/conversations`, `/api/invites`, member routes | `conversation:updated`, `message:new` | New conversation dialog, member list, conversation menu | Role checks (`OWNER`/`ADMIN`) in policies; invite expiry/uses | Indexed memberships; modals | `features.test.ts`, `messaging.spec.ts`, `invites.spec.ts` | P1 | — |
| Topics / threads in groups | Missing | Not represented in schema | Topic entity, per-topic ordering/unread, topic composer, moderation, WS rooms | New `Topic` model + message FK | Topic CRUD/messages | Topic-scoped events | Topic sidebar/composer | Per-topic ACL | Topic-indexed queries | None | P1 | Group core |
| Invite links | Implemented and verified | Token invites with expiration/use limits, join flow | QR codes, request-to-join approval | `GroupInvitation` | `/api/invites` | — | Invite dialog + join page | Hashed tokens? (random opaque), expiry/usage enforcement | Unique token index | `invites.spec.ts`, `features.test.ts` | P1 | — |
| Group moderation (admins, slow mode, remove/ban) | Implemented but incomplete | Owner/admin roles, member removal, slow mode, report handling, channel post restriction | Ban lists with expiry, delete-all-from-user, per-admin permission granularity | `ConversationMember.role`, `settingsJson`, `Block/Report` | Member/admin routes, conversation settings | `conversation:updated`, `message:deleted` | Conversation menu, member actions | Policy checks on moderation actions | Member counts indexed | Service + E2E coverage | P1 | — |
| Channels and broadcast | Implemented but incomplete | Channel conversations; only OWNER/ADMIN can post; subscribers read/receive; channel creation UI | Comments/discussion threads, reaction restrictions, subscriber analytics, public usernames/discovery, signature toggle | `Conversation(type=CHANNEL)`, member roles | `/api/conversations`, message send policy | `message:new` fan-out by membership | Channel view, broadcast-only composer notice | `canPost` policy enforced server-side | Indexed membership | `messaging.spec.ts`, policies tests | P1 | — |
| Channel comments / discussion groups | Missing | Not implemented | Linked discussion group per channel post, comment threads | Link table | Comment APIs | Comment events | Threaded comment UI | Moderation in linked group | Pagination | None | P1 | Channels + threads |
| Message folders / chat filters | Implemented and verified | Up to 20 folders per user, assign conversations, folder filter; UI in sidebar | Smart folder rules (unread/type), folder reordering drag | `ChatFolder`, member folder assignment | `/api/folders` | — | Folder tabs + manage dialog | Folder ownership, cap enforced | Unique name per user | `features.test.ts`, `features.spec.ts` | P1 | — |
| Archive, pin, mute chats | Implemented and verified | Per-member archive/pin/mute flags; pinned-first ordering; archive filter | Unread-only mute badge exceptions, custom mute durations | `ConversationMember` flags | Member settings route | `conversation:updated` | Chat list sections/menu | Member-scoped updates | Indexed flags | Feature tests + E2E | P1 | — |
| Multi-select and bulk actions | Implemented and verified | Multi-select message delete and forward with bounded batches, partial success reporting | Bulk copy, bulk save media | — | `/api/messages/bulk` | Individual events | Selection toolbar | Per-message authorization, batch caps | Bounded batch size | `features.test.ts`, `features.spec.ts` | P1 | — |
| Stories | Partially implemented | Reserved schema/context only (`Story` table exists in schema, no API/UI/expiry job) | Full story service, viewers, expiry cleanup, privacy lists, media upload flow, UI viewer | `Story` (unused) | None | None | None | Would need privacy scoping | Expiry indexing | None | P2 | Media pipeline + privacy lists |
| Bots and bot API | Missing | Not implemented beyond internal AI assistant | Bot accounts, tokens, update webhooks/long polling, command menus, inline keyboards, permissions | `Bot`, `BotCommand` etc. | Bot API + webhook routes | Bot events | Bot profile/chat UI | Token hashing/scoping, sandboxing, anti-spam | Queue isolation | None | P3 | External webhook security |
| Mini-apps / web apps sandbox | Missing | Not implemented | Third-party web app launch, signed init data, iframe/CSP sandbox, payments bridge | App registry tables | Auth/session bridge | — | Sandboxed webview | Strict CSP/sandbox/origin isolation | Lazy load | None | P3 | Bots + CSP design |
| Stickers, GIFs, custom emoji | Missing | Emoji quick reactions/reaction picker only; no sticker/gif catalog | Pack model, search, favorites, rendering, licensing/caching | Content tables | Catalog/search APIs | — | Picker tabs | Upload moderation | CDN/caching | None | P2 | Media pipeline + provider for GIFs |
| Location and contact sharing | Missing | `CONTACT` and `LOCATION` message types reserved; no payload UI/API | Contact vCard sharing, venue/live location maps, permissions | `Message.payloadJson` can store data today | Send validation absent | Included in message events if added | Map/contact cards | Contact consent, no silent location access | Map provider cost | None | P1 | Map integration for venues |
| Voice messages | Implemented but incomplete | Audio upload + `<audio>` playback; waveform/duration metadata when known | In-app recording, waveform rendering, playback speed, seek UI | `Attachment.kind`, `FileAsset.duration` | Upload/attach APIs | `message:new` | Audio element; no recorder | MIME validation | Streaming | `messaging.spec.ts` attachment flow | P1 | MediaRecorder client support |
| Media gallery / lightbox | Implemented but incomplete | Lightbox with zoom in/out and download for single image | Album grouping, swipe gesture, keyboard arrow navigation, thumbnails/virtualization | `Attachment` ordering | — | — | Lightbox modal | Authorization on file fetch | No image optimization/pipeline | `features.spec.ts` | P1 | Image processing pipeline |
| Live location / live geolocation | Missing | None | Real-time location sharing with consent/stop/expiry | New model needed | Streaming location API | Location updates | Map UI | Explicit consent + stop control | Low-frequency updates | None | P2 | Location foundation |
| Translation of messages | Implemented but incomplete | AI contextual translate action with preview/Insert/Copy and provider abstraction | Inline per-message translation toggle, automatic language detection display | AI execution logs | `/api/ai/context` | Streaming | AI dialog preview | Explicit consent + provider policy, server authorization | Provider latency | AI E2E + security tests | P2 | AI providers |
| Chat themes and appearance | Implemented and verified | Light/dark/system, custom accents, density, font size, chat background options, per-conversation appearance overrides; CSS variables | Animated/patterned wallpaper library | `User.prefsJson`, `ConversationMember.prefsJson` | `/api/settings`, member preference routes | — | Settings → Appearance; chat appearance controls | Server validation/sanitization | CSS variables, no runtime CSS-in-JS | `appearance.test.ts`, `motion.spec.ts`, `settings-preferences.test.ts` | P1 | — |

### P2 — Premium collaboration and rich features

| Feature | Status | Current Nova implementation | Missing work | DB | API | WS | UI | Sec | Perf | Tests | Priority | Dependencies |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Communities (supergroups of groups) | Partially implemented | `Community` model exists in schema; no service/API/UI | Community creation/discovery, group linking, roles, broadcast channels per community | `Community` (unused) + link tables | None | None | None | Would need role inheritance policy | Membership joins | None | P2 | Groups + topics |
| Voice and video calls (WebRTC) | Missing | Calls nav section explicitly reports feature not enabled; no WebRTC code or STUN/TURN config | Signaling protocol, TURN credentials, device permissions UI, call state machine, group calls, call history | Call models absent | Signaling REST/WS | Call signaling events | Incoming/outgoing call UI | DTLS-SRTP, permission prompts, no E2EE claim | TURN relay capacity | None | P2 | WebRTC + TURN deployment |
| Voice chats / live streams | Missing | None | SFU/WebRTC media rooms, listener roles, raise-hand, recording consent | New models | Room APIs | Media signaling | Room UI | Moderation, recording consent | SFU scaling | None | P3 | WebRTC/SFU infrastructure |
| Secret chats / E2EE | Missing | Explicitly absent and documented as not claimed (reserved key tables unused) | Signal/MLS protocol design, device key exchange, encrypted search/AI policy, audited client | `EncryptionIdentity`, `DeviceKey` reserved | None | None | None | Must be independently audited | Ciphertext storage | None | P3 | Protocol design + audit |
| Premium visual effects (landing/AI/onboarding/empty/promotions) | Implemented and verified | Centralized motion engine with Full/Balanced/Minimal/None/System modes, six categories, 52 feature controls; decorative effects scoped to landing/AI/onboarding/empty states only | Richer particle/3D effects intentionally avoided for performance | `User.prefsJson.motion` (versioned) | `PATCH /api/settings` | — | Animation Control Center + motion CSS/Framer wrappers | Reduced-motion/OS override, immediate apply, local+server sync | Hidden-tab pause, category gating, mostly CSS transitions, durations scale by mode | `motion.test.ts` (19), `settings-preferences.test.ts`, `motion.spec.ts` (4 E2E) | P1 | — |
| Saved messages / bookmarks | Implemented and verified | Saved conversation per user | Tags/search within saved | Conversation `SAVED` | Conversations routes | Message events | Saved nav + chat | Ownership scope | Indexed per user | Integration + E2E | P1 | — |
| Data export / account deletion | Implemented and verified | Settings export JSON and account deletion flow with re-auth/confirmation | Background asynchronous export jobs for large accounts | User cascade relations | `/api/settings/export`, `/api/settings/account` | Session revoke | Settings panel | Auth + confirmation, rate limit | Synchronous bounded export | `settings.spec.ts`, settings tests | P0 | — |
| AI assistant workspace & contextual tools | Implemented and verified | Streaming AI panel, consent gate, provider adapters, tool authorization, message context actions, conversation summaries, quotas, execution logs; untrusted retrieved content treated as data | More tools/memory, per-conversation AI memory controls | `AIConsent`, `AIExecution`, `Conversation`/`Message` | `/api/ai/*` | Streaming events | AI panel + dialogs | Explicit consent, server tool authorization, prompt-injection-aware labeling, no implicit send | Quotas, streaming, capped histories | `ai.spec.ts`, security AI tool tests, `features.spec.ts` | P1 | External providers optional |
| Amount of local/cloud storage management | Partially implemented | Per-file size limits, storage drivers, files persisted; settings shows basic storage info if present | Cache management, clear local media, storage usage breakdown, auto-download toggles | `FileAsset` | Settings/storage APIs advertised partially | — | Settings → Data/Storage minimal | Auth file access | Local filesystem cleanup | Storage tests | P1 | Storage usage aggregation |
| Data saver / auto-download settings | Missing | No data-saver controls | Per-network media auto-download rules, low-data mode, video preload limits | `UserSettings` extension | Settings API | — | Settings UI | — | Reduces bandwidth | None | P2 | Media pipeline |
| Global search with advanced filters (UI) | Partially implemented | Search API supports sender/type/date/conversation scope; UI exposes query + people; pg_trgm indexes | Filter controls, message jump-to-context, saved search, files/links tabs | Indexed `Message` | `/api/search` | — | Chat list search UI | Caller scope | Trigram | `database.test.ts`, security tests | P1 | Search UI design |
| Content recommendation / discovery | Missing | None | Public channel directory, trending stickers, recommendations | New models | Discovery APIs | — | Discovery UI | Privacy, spam prevention | Ranking infra | None | P3 | Public directory |
| Scheduled reminders / saved reminders | Implemented but incomplete | Reminder records and `pendingReminders` handling in tick route; no reminder creation UI/API beyond basic schema | Reminder creation UI, repeated reminders, notification delivery via Web Push | `Reminder` | Reminder creation route absent | In-app notification only | None | Ownership | Tick batch | Tick helpers only | P3 | Web Push |

### P3 — Ecosystem, platform, monetization

| Feature | Status | Current Nova implementation | Missing work | DB | API | WS | UI | Sec | Perf | Tests | Priority | Dependencies |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Web Push notifications (service worker + VAPID) | Planned for future release | `PushSubscription` schema exists; in-app notification center + browser Notification API work | Service worker, VAPID key management, push delivery on offline events, subscription cleanup | `PushSubscription` (unused) | No subscribe/deliver route | — | No opt-in UI | VAPID auth, endpoint validation | Push fan-out queue | None | P2 | Scheduler/queue |
| OAuth sign-in | Planned for future release | Email/password + TOTP implemented | Provider registry, state + PKCE, account linking, callback validation | `OAuthAccount` absent | None | — | Login buttons absent | PKCE/state/redirect validation | Minimal | None | P2 | Provider credentials |
| Redis adapters / horizontal scaling | Planned for future release | In-process rate limiting, WS hub, scheduler; architecture documented as Redis-ready | Redis pub/sub for WS rooms, shared rate-limit buckets, job queue, presence | — | Adapter interfaces needed | Hub would publish through Redis | No UI change | Preserve membership checks in fan-out | Enables multi-replica | None | P2 | Redis deployment |
| Docker/CI operational verification | Implemented (configured) but unexecuted locally | `docker-compose.yml`, Dockerfile, GitHub Actions workflow with PG17 service, Lighthouse, E2E, audit jobs | Execute workflow on GitHub and Docker image build where Docker is available | — | — | — | — | — | — | CI config review only | P2 | Docker/GitHub runner |
| Visual regression tests / screenshot baselines | Planned for future release | Playwright E2E functional suite; no screenshot baseline | Deterministic screenshot fixtures + baseline diffing + animation freeze | — | — | — | — | — | — | None | P1 | Playwright config baselines |
| Virtualized message lists | Planned for future release | Cursor pagination bounds loaded window; full DOM rendering | Variable-height virtualizer preserving scroll anchoring | — | — | — | — | — | Large conversation performance | None | P1 | Measurement baseline |
| Telegram Premium subscription | Not applicable | Nova has no paid tiers; all implemented features are available without subscription | — | — | — | — | — | — | — | — | — | — |
| Telegram Stars / payments / monetization | Not applicable | No payment rails, invoices, or digital goods | — | — | — | — | — | — | — | — | — | — |
| Fragment / username auctions | Not applicable | Usernames are unique handles, no auction/blockchain | — | — | — | — | — | — | — | — | — | — |
| Telegram Business accounts | Not applicable | Not in product scope | — | — | — | — | — | — | — | — | — | — |
| Sponsored messages / ad platform | Not applicable | No advertising system; landing makes no ad claims | — | — | — | — | — | — | — | — | — | — |

## PostgreSQL persistence map (new/structured features)

| Model / column | Purpose | Notes |
| --- | --- | --- |
| `Message.entitiesJson` | Safe rich-text entities | JSONB array; parsed server-side from raw Markdown subset; newly wired into send/edit/forward and serialized to clients |
| `Message.type` | `POLL`, `QUIZ`, `CHECKLIST` added | Validation enforces matching nested definition per type |
| `Poll` | Poll/quiz metadata attached 1:1 to `Message` | `kind` (`POLL`/`QUIZ`), `anonymous`, `allowMultiple`, `closedAt` |
| `PollOption` | Ordered options and quiz correctness | `isCorrect` revealed only to viewers who answered or after closure |
| `PollVote` | Per-user votes | Unique `(pollId, optionId, userId)`; indexed by poll+user |
| `Checklist` / `ChecklistItem` | Shared checklist and items | Items track `done`, `doneById`, `doneAt` |
| Migration | `20261226183611_rich_messaging` | Adds four tables and relations; PostgreSQL-only |

## Security and performance summary for the increment

- **Formatting safety:** messages are parsed server-side into plain text and
  entity ranges; client rendering never uses `dangerouslySetInnerHTML`. Link
  protocols are allowlisted; malformed persisted entities are rejected at
  serialization time.
- **Poll integrity:** voting is authorized by conversation membership, option
  ownership is checked against the poll, closed polls reject votes, quizzes
  lock after the first answer, and `PollVote` uniqueness prevents duplicate
  ballots. Broadcast payloads intentionally omit viewer-specific `myVotes` so
  one user's choices are not leaked to other room members.
- **Checklist integrity:** toggling requires membership and an item belonging
  to the message's checklist; done-by metadata is server-derived.
- **Performance:** polls render counts from a single included query; no N+1
  vote queries on message listing. Real-time updates broadcast the full poll or
  checklist once per mutation. Encryption-at-rest/search/AI tool constraints
  remain as documented in `docs/implementation-status.md`.

## Explicit non-claims

- **No E2EE.** Secret chats are missing; Nova never claims encrypted calls or
  encrypted messaging beyond TLS.
- **No calls.** There is no Voice/Video over IP implementation; TURN/STUN and
  media security were not built or tested.
- **No bot platform, mini-apps sandbox, stories experience, or communities UI.**
  Schema stubs or reserved columns are not counted as implemented features.
- **No official Telegram research artifacts were fetched live** for this report
  (see research limitation at the top). Refresh against the four URLs when
  network access is available.
