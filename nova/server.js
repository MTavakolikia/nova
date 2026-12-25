/**
 * Nova Messenger — custom server.
 *
 * Serves the Next.js application AND the WebSocket real-time engine on the
 * same port (3000), same origin. This satisfies the sandbox/gateway constraint
 * (only port 3000 is reachable) and keeps the client's WS address derivable
 * from the page origin (wss:// when the page is https://).
 *
 * The WS layer lives in ./server/ws/*.mjs (plain ESM) because this file runs
 * directly under Node, outside Next's compiler.
 */
import { createServer } from "node:http";
import { parse } from "node:url";
import next from "next";
import { WebSocketServer } from "ws";
import { attachHub } from "./server/ws/hub.mjs";
import { log } from "./server/ws/log.mjs";
import { prisma } from "./server/ws/auth.mjs";
import { describeDatabaseTarget, validateRuntimeEnvironment } from "./server/runtime-config.mjs";

const port = Number(process.env.PORT || process.env.WS_PORT || 3000);
const hostname = "0.0.0.0";
const isDev = process.env.NODE_ENV !== "production";

// Fail fast on invalid configuration (including non-PostgreSQL URLs) before
// Next.js starts or any request is served. Never log connection strings.
try {
  validateRuntimeEnvironment();
} catch (err) {
  log.error({ msg: "invalid_environment", err: String(err?.message ?? err) });
  process.exit(1);
}

try {
  await prisma.$queryRaw`SELECT 1`;
  log.info({ msg: "database_connected", target: describeDatabaseTarget() });
} catch (err) {
  log.error({
    msg: "database_unavailable",
    target: describeDatabaseTarget(),
    err: String(err?.message ?? err),
  });
  process.exit(1);
}

// Guard against the dev/prod mismatch: a production server start requires a
// production build; a dev server manages its own .next artifacts.
import { existsSync } from "node:fs";
if (!isDev && !existsSync("./.next/BUILD_ID")) {
  console.error(
    JSON.stringify({
      level: "error",
      msg: "NODE_ENV=production but .next/BUILD_ID is missing — run `npm run build` first.",
    })
  );
  process.exit(1);
}

const app = next({ dev: isDev, hostname, port });
const handle = app.getRequestHandler();

await app.prepare();
// Must be created after prepare() (Next.js requirement for custom servers).
const upgradeHandler = app.getUpgradeHandler();

// ---------------------------------------------------------------------------
// Super admin bootstrap
// ---------------------------------------------------------------------------
// The super admin account is provisioned from environment variables so a
// deployment can never lock itself out of administration. The password is
// Argon2id-hashed at rest and only changed when the configured value differs
// from the stored hash. Existing sessions are revoked on a password change.
// ---------------------------------------------------------------------------
async function ensureSuperAdmin() {
  const email = (process.env.SUPER_ADMIN_EMAIL || "").trim().toLowerCase();
  const username = (process.env.SUPER_ADMIN_USERNAME || "").trim().toLowerCase();
  const password = process.env.SUPER_ADMIN_PASSWORD || "";
  const displayName = (process.env.SUPER_ADMIN_NAME || "").trim() || "Super Admin";
  const anyConfigured = Boolean(email || username || password);

  if (!anyConfigured) {
    if (!isDev) {
      throw new Error("SUPER_ADMIN_EMAIL, SUPER_ADMIN_USERNAME and SUPER_ADMIN_PASSWORD are required in production");
    }
    return;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("SUPER_ADMIN_EMAIL must be a valid email address");
  }
  if (!/^[a-zA-Z0-9_]{3,32}$/.test(username)) {
    throw new Error("SUPER_ADMIN_USERNAME must be 3-32 letters, numbers or underscores");
  }
  if (password.length < 12 || password.length > 128 || /(change[_-]?me|example|placeholder)/i.test(password)) {
    throw new Error("SUPER_ADMIN_PASSWORD must be a strong 12-128 character secret");
  }

  const { hash, verify } = await import("@node-rs/argon2");
  const argonOpts = { memoryCost: 19456, timeCost: 2, parallelism: 1 };
  try {
    const existing = await prisma.user.findFirst({
      where: { OR: [{ email }, { username }] },
      select: { id: true, email: true, username: true, passwordHash: true },
    });
    let adminUserId;

    if (existing) {
      adminUserId = existing.id;
      // Guard against silently stealing another account's email/username.
      if (existing.email !== email) {
        const conflict = await prisma.user.findUnique({ where: { email }, select: { id: true } });
        if (conflict && conflict.id !== existing.id) {
          throw new Error("SUPER_ADMIN_EMAIL is already used by another account");
        }
      }
      if (existing.username !== username) {
        const conflict = await prisma.user.findUnique({ where: { username }, select: { id: true } });
        if (conflict && conflict.id !== existing.id) {
          throw new Error("SUPER_ADMIN_USERNAME is already used by another account");
        }
      }
      let passwordHash = existing.passwordHash;
      let passwordMatches = false;
      if (passwordHash) {
        try {
          passwordMatches = await verify(passwordHash, password);
        } catch {
          passwordMatches = false;
        }
      }
      if (!passwordMatches) passwordHash = await hash(password, argonOpts);

      await prisma.user.update({
        where: { id: existing.id },
        data: {
          email,
          username,
          displayName,
          role: "SUPER_ADMIN",
          emailVerified: new Date(),
          passwordHash,
          suspendedAt: null,
          suspendedReason: "",
          deletedAt: null,
        },
      });
      if (!passwordMatches) {
        await prisma.session.updateMany({
          where: { userId: existing.id, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }
    } else {
      const passwordHash = await hash(password, argonOpts);
      const created = await prisma.user.create({
        data: {
          email,
          username,
          displayName,
          role: "SUPER_ADMIN",
          emailVerified: new Date(),
          passwordHash,
          prefsJson: { locale: "en", theme: "system" },
        },
        select: { id: true },
      });
      adminUserId = created.id;
    }

    // Ensure the account has the same baseline records as registered users.
    const saved = await prisma.conversationMember.findFirst({
      where: { userId: adminUserId, conversation: { type: "SAVED", deletedAt: null } },
      select: { conversationId: true },
    });
    if (!saved) {
      await prisma.conversation.create({
        data: {
          type: "SAVED",
          title: "Saved Messages",
          members: { create: { userId: adminUserId, role: "OWNER" } },
        },
      });
    }
    await prisma.userAISettings.upsert({
      where: { userId: adminUserId },
      update: {},
      create: { userId: adminUserId },
    });
    log.info({ msg: "super_admin_ready", email, username });
  } catch (err) {
    log.error({ msg: "super_admin_bootstrap_failed", err: String(err?.message ?? err) });
    process.exit(1);
  }
}

await ensureSuperAdmin();

const server = createServer((req, res) => {
  // Reject obviously oversized request bodies early (API routes also enforce
  // per-route limits; this is a coarse first gate).
  const len = Number(req.headers["content-length"] || 0);
  if (len > 64 * 1024 * 1024) {
    res.writeHead(413, { Connection: "close" });
    res.end("Payload too large");
    return;
  }
  // Stamp the real peer address on an internal header (overwriting anything a
  // client sent) so IP-keyed rate limits cannot be spoofed when the app is
  // exposed directly without a trusted reverse proxy.
  req.headers["x-nova-remote-ip"] = req.socket.remoteAddress ?? "local";
  handle(req, res, parse(req.url ?? "/", true));
});

// Bound slow clients and idle keep-alive sockets so a single misbehaving
// connection cannot pin server resources indefinitely.
server.headersTimeout = Number(process.env.HTTP_HEADERS_TIMEOUT_MS || 65_000);
server.requestTimeout = Number(process.env.HTTP_REQUEST_TIMEOUT_MS || 120_000);
server.keepAliveTimeout = Number(process.env.HTTP_KEEPALIVE_TIMEOUT_MS || 65_000);

const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });

server.on("upgrade", (req, socket, head) => {
  const { pathname } = parse(req.url ?? "/", true);
  if (pathname === "/ws") {
    wss.handleUpgrade(req, socket, head, (ws) => {
      attachHub().onConnection(ws, req);
    });
    return;
  }
  // Delegated to Next.js (dev-mode HMR websocket and future internals).
  upgradeHandler(req, socket, head);
});

attachHub();
server.listen(port, hostname, () => {
  log.info({ msg: `nova server ready`, http: `http://${hostname}:${port}`, ws: `ws://${hostname}:${port}/ws`, dev: isDev });
});

// ---- In-process scheduler ---------------------------------------------------
// Runs the background-job tick (scheduled messages, reminders, expired token
// cleanup, AI retention) when CRON_SECRET is configured. Disable with
// ENABLE_INTERNAL_SCHEDULER=false to rely solely on an external scheduler.
const cronSecret = process.env.CRON_SECRET ?? "";
const schedulerEnabled =
  cronSecret.length >= 16 &&
  !/change[_-]?me/i.test(cronSecret) &&
  process.env.ENABLE_INTERNAL_SCHEDULER !== "false";
let schedulerTimer = null;
if (schedulerEnabled) {
  const rawInterval = Number(process.env.SCHEDULER_INTERVAL_MS || 60_000);
  const interval = Number.isFinite(rawInterval)
    ? Math.min(3_600_000, Math.max(10_000, Math.floor(rawInterval)))
    : 60_000;
  let running = false;
  const tick = async () => {
    if (running || shuttingDown) return;
    running = true;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/jobs/tick`, {
        method: "POST",
        headers: { authorization: `Bearer ${cronSecret}` },
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) {
        log.warn({ msg: "scheduler_tick_failed", status: res.status });
      }
    } catch (err) {
      log.warn({ msg: "scheduler_tick_error", err: String(err?.message ?? err) });
    } finally {
      running = false;
    }
  };
  schedulerTimer = setInterval(tick, interval);
  schedulerTimer.unref?.();
  setTimeout(tick, Math.min(interval, 5_000)).unref?.();
  log.info({ msg: "internal_scheduler_enabled", intervalMs: interval });
}

// ---- Graceful shutdown ------------------------------------------------------
// Stop accepting new work, stop background jobs, close live sockets, and let
// in-flight HTTP requests drain before forcing exit. Works for container
// orchestrators (SIGTERM) and local Ctrl+C (SIGINT).
let shuttingDown = false;
let shutdownTimer = null;

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info({ msg: "shutdown_started", signal });
  if (schedulerTimer) clearInterval(schedulerTimer);
  const hub = attachHub();
  const socketsClosed = hub.closeAll("server_shutdown");
  const forceMs = Math.max(1000, Number(process.env.SHUTDOWN_TIMEOUT_MS || 10_000));
  shutdownTimer = setTimeout(() => {
    log.warn({ msg: "shutdown_forced", timeoutMs: forceMs });
    process.exit(1);
  }, forceMs);
  shutdownTimer.unref?.();

  await new Promise((resolve) => {
    server.close(() => resolve(undefined));
    // Also close idle keep-alive connections so server.close can complete.
    server.closeIdleConnections?.();
  });
  try {
    wss.close();
  } catch { /* ignore */ }
  // Give WebSocket close frames a brief moment to flush before process exit.
  await new Promise((resolve) => setTimeout(resolve, 100));
  try {
    await prisma.$disconnect();
  } catch {
    /* best-effort pool shutdown */
  }
  if (shutdownTimer) clearTimeout(shutdownTimer);
  log.info({ msg: "shutdown_complete", socketsClosed });
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("uncaughtException", (err) => {
  log.error({ msg: "uncaught_exception", err: String(err?.stack ?? err) });
  void shutdown("uncaughtException");
});
process.on("unhandledRejection", (reason) => {
  log.error({ msg: "unhandled_rejection", err: String(reason) });
});
