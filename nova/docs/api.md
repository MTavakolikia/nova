# Nova — API reference

Base URL: same origin as the app (e.g. `https://your-host`). All endpoints are JSON unless noted. Authentication uses the `nova_session` HttpOnly cookie issued by login/register.

Error shape (uniform):

```json
{ "error": { "code": "rate_limited", "message": "Too many requests", "details": null } }
```

Mutating requests require `Content-Type: application/json` (or multipart for uploads) and a same-origin `Origin` header when present. Every API response carries an `x-request-id` header echoed in structured server logs (a caller-supplied safe request ID is preserved, otherwise one is generated).

---

## Auth

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| POST | `/api/auth/register` | – | `{email, username, displayName, password}` → sets session cookie; verification email issued (dev transport logs it) |
| POST | `/api/auth/login` | – | `{identifier, password, totp?}` → sets session cookie; 2FA required when enrolled |
| POST | `/api/auth/logout` | ✓ | Revokes current session, clears cookie |
| GET | `/api/auth/me` | ✓ | Current profile incl. privacy/notification/preference JSON |
| PATCH | `/api/auth/me` | ✓ | Update displayName/username/bio/statusText/avatarFileId |
| POST | `/api/auth/verify-email` | – | `{token}` — single-use |
| POST | `/api/auth/resend-verification` | – | `{email}` — uniform response |
| POST | `/api/auth/forgot-password` | – | `{email}` — uniform response |
| POST | `/api/auth/reset-password` | – | `{token, password}` — revokes all sessions |
| GET | `/api/auth/2fa` | ✓ | `{enabled}` |
| POST | `/api/auth/2fa` | ✓ | Start enrollment → `{secret, uri}` |
| PUT | `/api/auth/2fa` | ✓ | `{totp}` → `{enabled, recoveryCodes}` |
| DELETE | `/api/auth/2fa` | ✓ | `{totp}` → disable |
| GET | `/api/auth/sessions` | ✓ | Active sessions (device list) |
| POST | `/api/auth/sessions` | ✓ | `{sessionId}` revoke one · `{all: true}` revoke others |

## Conversations

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| GET | `/api/conversations?filter=all\|private\|groups\|channels\|archived\|unread` | ✓ | Chat list with previews, unread counts, pinned message |
| POST | `/api/conversations` | ✓ | `{type: PRIVATE, peerUserId}` or `{type: GROUP\|CHANNEL, title, description?, memberIds?}` |
| GET | `/api/conversations/:id` | ✓ | Detail + members + caller's state |
| PATCH | `/api/conversations/:id` | ✓ admin | Edit title/description/avatar/slowModeSeconds |
| PUT | `/api/conversations/:id` | ✓ | Caller's member settings `{muted, archived, pinned, folderId}` |
| DELETE | `/api/conversations/:id` | ✓ | Leave (ownership transfers or empty conversation archives) |
| GET | `/api/conversations/:id/messages?before\|after\|limit` | ✓ | Cursor-paginated history (limit ≤ 100) |
| POST | `/api/conversations/:id/messages` | ✓ | `{type, content, replyToId?, attachmentIds?, payload?, scheduledFor?}` → serialized message |
| POST | `/api/conversations/:id/members` | ✓ admin | `{userIds}` add members |
| PATCH | `/api/conversations/:id/members` | ✓ admin | `{userId, role}` change role |
| DELETE | `/api/conversations/:id/members` | ✓ admin | `{userId}` remove member |
| GET/PUT | `/api/conversations/:id/draft` | ✓ | Per-user draft |
| GET/POST/DELETE | `/api/conversations/:id/invite` | ✓ admin | Invite links (expiry, usage limits, revocation) |
| POST | `/api/join` | ✓ | `{token}` join via invite |

## Messages

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| PATCH | `/api/messages/:id` | ✓ sender | `{content}` edit (records history) |
| DELETE | `/api/messages/:id` | ✓ sender/admin | Soft delete for everyone |
| POST | `/api/messages/:id` | ✓ | `{action: "react", emoji}` · `{action: "pin", pinned}` · `{action: "forward", targetConversationIds}` |
| POST | `/api/messages/bulk` | ✓ | `{action: "delete", messageIds}` (≤ 50) returns `{deleted, failed}`; `{action: "forward", messageIds, targetConversationIds}` (≤ 10 targets) re-checks message access and target membership per item |

## Folders

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| GET | `/api/folders` | ✓ | Caller's folders ordered by `orderIdx` |
| POST | `/api/folders` | ✓ | `{name, emoji?}` create (max 20 per user; `409` at limit) |
| PATCH | `/api/folders/:id` | ✓ owner | Rename/update folder styling |
| DELETE | `/api/folders/:id` | ✓ owner | Delete folder and clear member `folderId` references |

Assign a chat to a folder with `PUT /api/conversations/:id` `{folderId}`; the folder must belong to the caller.

## Files

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| POST | `/api/files/upload` | ✓ | multipart `file` → `{file: {id, name, mimeType, size, ...}}` (extension + signature validated, server-derived MIME, scanned) |
| GET | `/api/files/:id` | ✓ owner/member | Authorized download (`?inline=1` for images; `nosniff` + disposition) |

## Search

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| GET | `/api/search?q=&scope=messages\|users&conversationId=&senderId=&type=&from=&to=` | ✓ | Message results are scoped to the caller's conversations |

## Contacts / moderation

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| GET | `/api/contacts` | ✓ | Contacts + blocked list |
| POST | `/api/contacts` | ✓ | `{action: add\|remove\|block\|unblock\|report, ...}` |

## Notifications

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| GET | `/api/notifications?limit=` | ✓ | Feed + unread count |
| POST | `/api/notifications` | ✓ | `{ids}` or `{all: true}` mark read |

## Settings / privacy

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| PATCH | `/api/settings` | ✓ | `{privacy?, notifications?, preferences?}` |
| POST | `/api/settings` | ✓ | Personal data export (JSON) |
| DELETE | `/api/settings` | ✓ | `{password, confirm: "DELETE"}` account deletion |

## AI

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| GET | `/api/ai/models` | ✓ | Credential-free model catalog + usage + settings |
| GET/POST | `/api/ai/conversations` | ✓ | List / create (model binding) |
| GET/PATCH/DELETE | `/api/ai/conversations/:id` | ✓ | History / rename+rebind / soft delete |
| POST | `/api/ai/conversations/:id/chat` | ✓ | **SSE stream** — events: `delta {text}`, `done {messageId}`, `error {message}`, `end` |
| POST | `/api/ai/actions` | ✓ | One-shot transforms: `rewrite, grammar, translate, summarize, tone, smart_reply, explain_code, summary_conversation` |
| GET/PATCH/DELETE | `/api/ai/usage` | ✓ | Usage history / settings (quota, tools, retention) / clear history |

## Super admin

All `/api/admin/**` routes require an authenticated, active `SUPER_ADMIN` (`role === "SUPER_ADMIN"`). Regular users receive `403`; unauthenticated or suspended/deleted accounts receive `401`. Mutations require JSON and same-origin CSRF checks, are rate-limited, and are recorded in the audit log with actor/action/target metadata.

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/admin/overview` | Platform totals, reports, AI usage, audit/storage, realtime and runtime stats |
| GET | `/api/admin/users?q=&role=&status=&page=&limit=` | Search/filter users with session counts (no secrets) |
| POST | `/api/admin/users` | Create a user (`email, username, displayName, password, role?, emailVerified?`) |
| GET | `/api/admin/users/:id` | User detail with activity counts and recent sessions |
| PATCH | `/api/admin/users/:id` | Update profile/role/verification/password/suspension; returns `{ user, revokedSessions }` |
| DELETE | `/api/admin/users/:id` | Soft-delete user, revoke sessions and disconnect sockets |
| POST | `/api/admin/users/:id/restore` | Restore a soft-deleted user |
| POST | `/api/admin/users/:id/revoke-sessions` | Revoke all active sessions and close realtime sockets |
| GET | `/api/admin/conversations?q=&type=&status=&page=&limit=` | Search conversations with creator and counts |
| GET/PATCH/DELETE | `/api/admin/conversations/:id` | Inspect, edit metadata, or soft-delete a conversation |
| POST | `/api/admin/conversations/:id/restore` | Restore a soft-deleted conversation |
| GET | `/api/admin/messages?q=&conversationId=&senderId=&status=&page=&limit=` | Search messages |
| PATCH | `/api/admin/messages/:id` | `{ deleted: boolean }` soft-delete/restore a message for all members |
| GET | `/api/admin/reports?status=&targetType=&page=&limit=` | Moderation queue with target previews |
| PATCH | `/api/admin/reports/:id` | `{ status: "OPEN" \| "RESOLVED" \| "DISMISSED", resolutionNote? }` |
| GET | `/api/admin/audit?q=&action=&userId=&page=&limit=` | Audit trail with actor and metadata |
| GET | `/api/admin/ai?days=1..90` | AI usage by provider/model/purpose/day and tool execution stats |

## Ops

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| GET | `/api/health` | – | Detailed safe status: DB check, realtime hub stats, uptime (no sensitive data) |
| GET | `/api/health/live` | – | Process liveness probe; never touches dependencies (`no-store`) |
| GET | `/api/health/ready` | – | Readiness probe: database query; `503` with `not_ready` when unreachable (`no-store`) |
| POST | `/api/jobs/tick` | `Authorization: Bearer CRON_SECRET` | Scheduled messages, reminders, token cleanup |

---

## WebSocket protocol (`/ws`)

Client → server events:

| Event | Payload | Notes |
| --- | --- | --- |
| `heartbeat` | `{}` | keepalive → `heartbeat_ack` |
| `subscribe` | `{conversationId}` | membership-verified room join |
| `unsubscribe` | `{conversationId}` | |
| `typing` | `{conversationId}` | rate-limited |
| `read` | `{conversationId, seq}` | mark read up to seq → receipts |
| `delivered` | `{conversationId, messageIds[]}` | delivery ACKs |

Server → client events: `hello`, `presence {online[]}`, `message:new {message}`, `message:updated`, `message:deleted`, `message:reactions`, `receipts {kind, conversationId, ...}`, `typing`, `notification`, `conversation:updated`, `error {code}`.

Close codes: `4001 unauthorized`, `4008 too_many_connections`.
