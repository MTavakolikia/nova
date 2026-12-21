# Nova — Known limitations

Stated honestly, as required by the project's own engineering rules. Everything listed here is either not implemented or implemented only as a documented integration boundary.

## Not implemented (honest gaps)

1. **End-to-end encryption — NOT implemented.** The application encrypts traffic in transit (HTTPS/WSS) and stores data with server-side protections, but the **server can read message content**. Reserved schema tables (`EncryptionIdentity`, `DeviceKey`) exist but no code uses them. No Signal/MLS integration. The UI states this explicitly.

2. **Voice & video calls — NOT implemented.** The nav includes a Calls section that reports "Voice and video calls are not enabled in this deployment." No WebRTC, STUN/TURN, or media infrastructure exists. No simulated call UI is presented as functional.

3. **SMTP — boundary only.** Without `SMTP_HOST`, verification/reset links print to the dev server log. If `SMTP_HOST` is set, the transport explicitly refuses to fake delivery — wire nodemailer (or a provider API) as documented in `docs/deployment.md`.

4. **S3 storage — boundary only.** `STORAGE_DRIVER=s3` throws a descriptive error; the local disk driver is the shipped implementation. The storage interface (`putObject/getObject/…`) is the integration surface.

5. **Redis — boundary only.** Rate limits, presence fan-out, and job state are in-process (single-instance only). Multi-instance deployments must implement the documented Redis adapters before scaling out.

6. **Malware scanning — structural checks only.** Magic-byte signature validation and extension checks run in-process; the `MALWARE_SCAN_URL` integration posts files to an external scanner and requires a clean verdict, but no scanner ships with the repo.

7. **Message-level rich rendering.** Plain text (with code-block detection) is rendered; bold/italic entity rendering, link previews (untrusted-URL fetching is deliberately absent), stickers, GIFs, polls, location/contact cards have schema support (`type`, `payloadJson`) but no dedicated UI. Links in messages are plain text, not auto-anchored.

8. **Push notifications.** In-app notifications and browser notifications (Notification API, content hidden when enabled) work; Web Push (service worker + VAPID) has schema (`PushSubscription`) but no delivery implementation.

9. **BullMQ.** The prompt specified BullMQ+Redis for background jobs; without Redis the scheduler is the `POST /api/jobs/tick` endpoint. The job handlers are written so a BullMQ worker can adopt them unchanged.

10. **OAuth sign-in.** The spec lists OAuth support; the implementation covers email+password, verification, reset, 2FA, sessions, and devices. OAuth providers (state + PKCE) are an integration task in `src/server/auth`.

11. **E2EE-adjacent features.** Because E2EE is not implemented, "AI processing of encrypted conversations" consent flows and encrypted search do not exist. AI processing of message content is server-side and covered by the plain tool-authorization model.

12. **Search on SQLite.** Message search uses `LIKE` (case-insensitive for ASCII). Persian text search works but without stemming/normalization; PostgreSQL `tsvector` is the documented production path.

13. **Message list virtualization.** Cursor pagination bounds memory, but the DOM renders the loaded window (~60 messages) without a virtualization library — fine for the target scale, a future optimization at scale.

14. **Group E2EE/MLS, calling quality metrics, group call UI** — same as (1)/(2).

15. **Rate limiting is per-instance.** Restarting the server resets buckets; the test suite and docs call this out. Not a bug — a property of the in-memory adapter.

## Deliberate design decisions that may differ from the prompt

- **Custom session auth** instead of Better Auth/Auth.js (rationale in `docs/architecture.md` §8). All requested features (verification, reset, 2FA, rotation, revocation, device management) are implemented.
- **Prompt asked for "latest stable" Next.js with shadcn/ui;** the shipped UI uses Tailwind + Radix-primitive-style hand-rolled components with shadcn conventions (class-variance-authority utilities were dropped in favor of a smaller `cn()` + CSS variables) to keep the bundle lean and avoid a heavy component scaffold in a single-pass build.
- **Built-in managed AI provider** ships enabled so the assistant works with zero configuration; disable by not exposing it in the registry if policy requires.
