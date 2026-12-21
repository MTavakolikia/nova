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

const port = Number(process.env.PORT || process.env.WS_PORT || 3000);
const hostname = "0.0.0.0";
const isDev = process.env.NODE_ENV !== "production";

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
if (schedulerEnabled) {
  const rawInterval = Number(process.env.SCHEDULER_INTERVAL_MS || 60_000);
  const interval = Number.isFinite(rawInterval)
    ? Math.min(3_600_000, Math.max(10_000, Math.floor(rawInterval)))
    : 60_000;
  let running = false;
  const tick = async () => {
    if (running) return;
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
  const timer = setInterval(tick, interval);
  timer.unref?.();
  setTimeout(tick, Math.min(interval, 5_000)).unref?.();
  log.info({ msg: "internal_scheduler_enabled", intervalMs: interval });
}
