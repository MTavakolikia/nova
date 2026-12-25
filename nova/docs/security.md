# Nova — Security

Security is a first-class requirement. This document contains the threat model, the controls mapped against OWASP Top 10 / ASVS-relevant areas, and an **honest statement of what is and is not implemented**.

## 1. Trust model and boundaries

```
Browser (untrusted) ──HTTPS/WSS──▶ Edge/reverse proxy ──▶ Nova Node process
                                                            │
                    ┌───────────────────────────────────────┤
                    │             │             │            │
                PostgreSQL       Storage      AI providers   Scheduler
                (trusted,     (private,     (external,     (trusted,
                 encrypted)    authorized)   untrusted)     secret-auth)
```

- The browser is untrusted. Every authorization decision is derived from the **server-verified session**; user IDs, conversation IDs, and roles supplied by clients are inputs to validation, never proof of authority.
- AI providers are external third parties: only explicitly authorized, explicitly scoped content is sent to them.
- Uploaded files are untrusted data: signature-checked, sandboxed storage keys, never executed.

## 2. Threat model (abuse cases → controls)

| # | Threat | Control |
| --- | --- | --- |
| T1 | Credential stuffing / brute force | Argon2id hashing; per-identifier AND per-IP token-bucket limits; uniform `invalid_credentials` responses; login event audit |
| T2 | User enumeration | Registration, password reset, and email verification return uniform responses regardless of account existence; timing is not perfectly uniform (documented limitation) |
| T3 | Session theft | 256-bit opaque tokens stored **hashed** (SHA-256); HttpOnly + SameSite=Lax + Secure(prod) cookies; rotation on login; absolute expiry (30 d); revocation honored on HTTP *and* WS |
| T4 | Session fixation | New session issued at every login; old session revoked |
| T5 | CSRF | SameSite=Lax cookies + **origin check on every mutation** + JSON/multipart content-type requirement (cross-site form posts cannot set either) |
| T6 | XSS | No `dangerouslySetInnerHTML` on user content; message bodies rendered as plain text; AI markdown via ReactMarkdown (no raw HTML); strict CSP (`default-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`); `X-Content-Type-Options: nosniff` |
| T7 | SQL injection | Prisma parameterized queries exclusively; no raw SQL string building |
| T8 | IDOR / BOLA | Central policy module (`src/server/policies/conversations.ts`); every conversation/message/file access re-checks membership server-side; unauthorized access returns **404** (no existence leak) — covered by security tests |
| T9 | Privilege escalation | Role checks (`OWNER/ADMIN/MEMBER/SUBSCRIBER`) in policies; owner removal protected; role changes restricted to admins; every `/api/admin/**` route additionally requires an active `SUPER_ADMIN` via `assertSuperAdmin`; self-demotion and last-active-admin removal are blocked; tests cover both |
| T10 | WS abuse (flooding, room manipulation, event injection) | Authenticated upgrade; membership-verified subscriptions; per-connection token bucket; payload size caps; connection cap per user; heartbeats kill half-open sockets |
| T11 | Malicious uploads | Extension allowlist **and** magic-byte validation (mismatch → reject); stored MIME type derived server-side from the validated extension (client `File.type` ignored); unpredictable storage keys (user filenames never touch paths); path-traversal-resistant key resolution; 50 MB cap; private objects (downloads only through the authorized endpoint); malware-scan pipeline boundary; `nosniff` + `Content-Disposition` on download |
| T12 | Prompt injection (direct & indirect) | Conversation content enters provider context only via explicitly invoked tools; tool results wrapped in `<<<DATA>>>` markers; system prompt forbids following instructions inside data; tools can never perform irreversible actions |
| T13 | AI tool authorization bypass | Tools re-verify membership server-side on every call; zod-validated args; executions audited with status; 20 s timeouts; test coverage for denied/invalid args |
| T14 | Secret exposure | Provider keys and `SERVER_ENCRYPTION_KEY` only in server env; never logged, never serialized to clients; provider error scrubbing; `.env` git-ignored, `.env.example` placeholders only |
| T15 | SSRF | No user-supplied URLs are fetched server-side (link previews are not implemented — see limitations); scan/webhook endpoints come from server env only |
| T16 | DoS / resource exhaustion | Global + scoped rate limits on every route; body-size gates at the server and route level; WS message caps; pagination limits everywhere (max 100); AI daily token quotas |
| T17 | Data at rest | TOTP secrets encrypted with AES-256-GCM (auth-tag verified); passwords Argon2id; session tokens hashed; file checksums recorded; backup artifacts optionally AES-256-GCM encrypted (`BACKUP_ENCRYPTION_KEY`) and verified via SHA-256 manifests |
| T18 | Account takeover recovery | Password reset via single-use hashed 1-hour tokens; resets revoke **all** sessions; recovery codes hashed, single-use |

## 3. OWASP Top 10 (2021) mapping

- **A01 Broken Access Control** — policy module + tests (IDOR, escalation).
- **A02 Cryptographic Failures** — Argon2id, AES-256-GCM field crypto, HTTPS/HSTS enforced at headers/proxy layer.
- **A03 Injection** — Prisma-only DB access, zod validation on all inputs, no HTML rendering of untrusted content.
- **A04 Insecure Design** — threat model above; delivery-state machine; explicit tool confirmations by design (draft-only).
- **A05 Security Misconfiguration** — security headers in `next.config.ts`, non-root Docker user, `.env` hygiene, secrets via env.
- **A06 Vulnerable Components** — pinned majors; `npm audit` in CI.
- **A07 Auth Failures** — T1/T3/T4 controls + 2FA + session management.
- **A08 Data Integrity Failures** — origin checks, checksum verification on downloads, signed scheduler endpoint.
- **A09 Logging & Monitoring Failures** — structured JSON logs, `AuditLog` for auth/security/AI/file events; **never** logs passwords, tokens, cookies, keys, or message content.
- **A10 SSRF** — no server-side fetching of user URLs; env-pinned endpoints only.

## 4. End-to-end encryption — honest status

**Nova does NOT implement end-to-end encryption in this version, and does not claim it.**

- Messages are protected **in transit** (HTTPS/WSS; HSTS) and **at rest** on the server (filesystem/DB permissions; disk-encryption-ready). That is transport and storage security, not E2EE.
- The `EncryptionIdentity` and `DeviceKey` tables exist as reserved schema so a future subsystem does not require a destructive migration. **No code path reads or writes them today.**
- When E2EE is implemented, it must be a separately designed, separately tested subsystem using established audited protocols (e.g. a Signal-Protocol implementation for private chats, MLS for groups) — never bespoke cryptography. The UI deliberately surfaces: "End-to-end encryption is not active in this build."
- Consequences stated plainly: the server can read message content; AI processing of message content (via tools) happens server-side; backups/search/indexes operate on plaintext server-side. All of these are documented here rather than hidden.

## 5. AI-specific security

- **Scoped context:** only the AI conversation's own history goes to the provider. No messenger content is implicitly included.
- **Tool pipeline:** zod validation → membership re-check → execution → audit (`AIExecution`) → bounded retries. Tools return data the user already has access to; `draft_message` never sends.
- **Consent:** `UserAISettings.providerConsent` must be enabled before chat or quick actions send content to a provider (returns 403 `ai_consent_required`); `UserAISettings.allowTools` separately gates tool use. Both are toggled in Settings → AI, alongside the provider-data notice ("AI features send message content to the selected provider").
- **Rate limits & quotas:** per-user AI request limits and daily token quotas; usage is itemized in `AIUsage`.
- **Error hygiene:** provider errors are scrubbed (API keys replaced with `[redacted]`) before any message reaches a client.

## 6. Logging policy

Structured JSON logs (stdout) with per-request correlation IDs (`x-request-id`) and the `AuditLog` table record: registration, login/login-failure/2FA-failure, logout, email verification, password reset, session revocation, 2FA changes, settings changes, conversation/member administration, folder changes, bulk message actions, super-admin user/content/report moderation actions, uploads, flagged files, AI settings/tool executions, reports, account deletion, rate-limit hits.

Explicitly never logged: passwords, session tokens, cookies, API keys, private message content, file contents.

## 7. Production hardening checklist

- [x] Configure real SMTP (`SMTP_HOST` …) — nodemailer transport shipped (`docs/deployment.md`).
- [x] Run on PostgreSQL 17+ with least-privilege credentials and TLS (PostgreSQL-only runtime; see `docs/postgresql-migration.md` and `docs/deployment.md`).
- [ ] Configure Redis adapters for rate limits, pub/sub fan-out, and job coordination (multi-instance requirement; not wired yet).
- [ ] Configure an external malware scanner (`MALWARE_SCAN_URL`).
- [ ] Run behind a TLS-terminating proxy (nginx sample provided) with `Secure` cookies active (automatic in production NODE_ENV) and `TRUST_PROXY=true` only when the proxy overwrites forwarding headers.
- [ ] Set `CRON_SECRET` (required in production); the internal scheduler in `server.js` ticks jobs every minute unless `ENABLE_INTERNAL_SCHEDULER=false`.
- [ ] Set `SUPER_ADMIN_EMAIL`, `SUPER_ADMIN_USERNAME`, and a strong `SUPER_ADMIN_PASSWORD` (required in production); rotate the password via env and restart to revoke existing admin sessions.
- [ ] Enable dependency scanning (`npm audit`, Dependabot) — wired in CI.
- [x] Configure encrypted backups and tested restores (`npm run db:backup --verify` with optional `BACKUP_ENCRYPTION_KEY`; see `docs/database-backup-recovery.md`).
