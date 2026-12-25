/**
 * Nova real-time engine — WebSocket hub.
 *
 * Lives as a singleton on globalThis so that both this custom server process
 * and Next.js route handlers (running in the same Node process) share one
 * connection registry. This is the in-process equivalent of Redis Pub/Sub;
 * when REDIS_URL is configured in a multi-instance deployment, publishes fan
 * out through Redis (see docs/architecture/realtime.md).
 *
 * Security model:
 *  - Every connection is authenticated at upgrade time (session cookie).
 *  - Every client event is validated (zod-like manual validation here, since
 *    this module runs outside Next's compiler) and authorized against DB
 *    membership before any fan-out.
 *  - Per-connection token-bucket rate limits prevent flooding.
 *  - Private events never cross user boundaries: room subscription is granted
 *    only after server-side membership verification.
 */
import { prisma, authenticateUpgrade } from "./auth.mjs";
import { log } from "./log.mjs";

const CLIENT_LIMIT = {
  tokens: 40,           // bucket size
  refillPerSecond: 8,   // refill rate
};

function validStr(v, max = 512) {
  return typeof v === "string" && v.length > 0 && v.length <= max;
}

function parseJsonObject(value) {
  let candidate = value;
  if (typeof candidate === "string") {
    try {
      candidate = JSON.parse(candidate || "{}");
    } catch {
      return {};
    }
  }
  return candidate && typeof candidate === "object" && !Array.isArray(candidate) ? candidate : {};
}

class Hub {
  constructor() {
    this.byUser = new Map(); // userId -> Set<WebSocket>
    this.bySocket = new Map(); // WebSocket -> conn meta
    this.rooms = new Map(); // conversationId -> Set<WebSocket>
    this.startedAt = Date.now();
  }

  stats() {
    return {
      connections: this.bySocket.size,
      users: this.byUser.size,
      rooms: this.rooms.size,
      uptimeSec: Math.floor((Date.now() - this.startedAt) / 1000),
    };
  }

  // ---- connection lifecycle ------------------------------------------------

  async onConnection(ws, req) {
    // Buffer any frames the client sends between handshake completion and the
    // end of upgrade authentication: the client may legitimately fire its
    // 'open' handler (and send `subscribe`) before the async session lookup
    // finishes. Without buffering those frames would be silently dropped.
    const pendingFrames = [];
    const bufferFrame = (raw) => {
      if (pendingFrames.length < 64) pendingFrames.push(raw);
    };
    ws.on("message", bufferFrame);

    const auth = await authenticateUpgrade(req);
    if (!auth) {
      ws.close(4001, "unauthorized");
      return;
    }
    const { userId, sessionId, user } = auth;

    // Connection cap per user (multi-device: web + mobile + ...)
    const maxPerUser = Number(process.env.WS_MAX_CONNECTIONS_PER_USER || 5);
    const existing = this.byUser.get(userId);
    if (existing && existing.size >= maxPerUser) {
      // drop the oldest connection to make room
      const oldest = existing.values().next().value;
      if (oldest) {
        oldest.close(4008, "too_many_connections");
      }
    }

    ws.isAlive = true;
    ws.on("pong", () => { ws.isAlive = true; });

    const conn = {
      ws,
      userId,
      sessionId,
      rooms: new Set(),
      bucket: CLIENT_LIMIT.tokens,
      lastRefill: Date.now(),
    };
    this.bySocket.set(ws, conn);
    if (!this.byUser.has(userId)) this.byUser.set(userId, new Set());
    this.byUser.get(userId).add(ws);

    ws.off("message", bufferFrame);
    ws.on("message", (raw) => this.onMessage(conn, raw));
    ws.on("close", () => this.onClose(conn));
    ws.on("error", (err) => {
      log.warn({ msg: "ws socket error", userId, err: String(err?.message || err) });
      try { ws.close(); } catch { /* ignore */ }
    });

    // Replay frames that arrived during authentication, before hello.
    for (const raw of pendingFrames) {
      void this.onMessage(conn, raw);
    }

    this.send(ws, {
      type: "hello",
      userId,
      displayName: user.displayName,
      serverTime: new Date().toISOString(),
    });
    this.scheduleBroadcastPresence();
    log.debug({ msg: "ws connected", userId });
  }

  onClose(conn) {
    this.bySocket.delete(conn.ws);
    const set = this.byUser.get(conn.userId);
    if (set) {
      set.delete(conn.ws);
      if (set.size === 0) {
        this.byUser.delete(conn.userId);
        // touch lastActiveAt for presence/"last seen"
        prisma.user
          .update({ where: { id: conn.userId }, data: { updatedAt: new Date() } })
          .catch(() => {});
      }
    }
    for (const room of conn.rooms) {
      const rset = this.rooms.get(room);
      if (rset) {
        rset.delete(conn.ws);
        if (rset.size === 0) this.rooms.delete(room);
      }
    }
    this.scheduleBroadcastPresence();
  }

  // ---- rate limiting ---------------------------------------------------------

  allowRate(conn) {
    const now = Date.now();
    const elapsed = (now - conn.lastRefill) / 1000;
    conn.bucket = Math.min(CLIENT_LIMIT.tokens, conn.bucket + elapsed * CLIENT_LIMIT.refillPerSecond);
    conn.lastRefill = now;
    if (conn.bucket < 1) return false;
    conn.bucket -= 1;
    return true;
  }

  // ---- inbound events ----------------------------------------------------------

  async onMessage(conn, raw) {
    if (!this.allowRate(conn)) {
      this.send(conn.ws, { type: "error", code: "rate_limited", message: "Too many events; slow down." });
      return;
    }
    let data;
    try {
      data = JSON.parse(raw.toString());
    } catch {
      this.send(conn.ws, { type: "error", code: "bad_json" });
      return;
    }
    if (!data || typeof data !== "object" || !validStr(data.type, 64)) {
      this.send(conn.ws, { type: "error", code: "bad_event" });
      return;
    }

    try {
      switch (data.type) {
        case "heartbeat":
          this.send(conn.ws, { type: "heartbeat_ack", serverTime: new Date().toISOString() });
          return;

        case "subscribe": {
          // Client subscribes to a conversation room after opening it.
          // Authorization: must be an active member of the conversation.
          if (!validStr(data.conversationId, 64)) return this.bad(conn, "bad_conversation_id");
          const member = await prisma.conversationMember.findFirst({
            where: { conversationId: data.conversationId, userId: conn.userId, leftAt: null },
          });
          if (!member) return this.bad(conn, "not_a_member");
          if (!this.rooms.has(data.conversationId)) this.rooms.set(data.conversationId, new Set());
          this.rooms.get(data.conversationId).add(conn.ws);
          conn.rooms.add(data.conversationId);
          this.send(conn.ws, { type: "subscribed", conversationId: data.conversationId });
          return;
        }

        case "unsubscribe": {
          if (!validStr(data.conversationId, 64)) return;
          const rset = this.rooms.get(data.conversationId);
          if (rset) {
            rset.delete(conn.ws);
            if (rset.size === 0) this.rooms.delete(data.conversationId);
          }
          conn.rooms.delete(data.conversationId);
          return;
        }

        case "typing": {
          if (!validStr(data.conversationId, 64)) return this.bad(conn, "bad_conversation_id");
          const member = await prisma.conversationMember.findFirst({
            where: { conversationId: data.conversationId, userId: conn.userId, leftAt: null, conversation: { deletedAt: null } },
          });
          if (!member) return this.bad(conn, "not_a_member");
          this.publishToConversation(data.conversationId, {
            type: "typing",
            conversationId: data.conversationId,
            userId: conn.userId,
          }, { exceptUserId: conn.userId, exceptSocket: conn.ws });
          return;
        }

        case "read": {
          // Mark read up to a sequence number; fan out read receipts to senders.
          if (!validStr(data.conversationId, 64) || !Number.isInteger(data.seq) || data.seq < 0 || data.seq > Number.MAX_SAFE_INTEGER) {
            return this.bad(conn, "bad_read_payload");
          }
          const member = await prisma.conversationMember.findFirst({
            where: { conversationId: data.conversationId, userId: conn.userId, leftAt: null, conversation: { deletedAt: null } },
            include: { user: { select: { privacyJson: true } } },
          });
          if (!member) return this.bad(conn, "not_a_member");
          const prev = member.lastReadSeq ?? 0;
          if (data.seq <= prev) return;
          // Conditional update closes the check-then-write race between tabs.
          const advanced = await prisma.conversationMember.updateMany({
            where: { id: member.id, lastReadSeq: { lt: data.seq } },
            data: { lastReadSeq: data.seq },
          });
          if (advanced.count === 0) return;
          const privacy = parseJsonObject(member.user?.privacyJson);
          // Read receipts are opt-out: when disabled, advance the caller's own
          // cursor but do not emit receipts to other users.
          if (privacy.readReceipts === false) return;
          // read receipts for messages in (prev, seq]
          const msgs = await prisma.message.findMany({
            where: {
              conversationId: data.conversationId,
              seq: { gt: prev, lte: data.seq },
              senderId: { not: conn.userId },
              deletedAt: null,
              // Unpublished scheduled messages stay invisible to other members.
              OR: [
                { scheduledFor: null },
                { publishedAt: { not: null } },
                { senderId: conn.userId },
              ],
            },
            select: { id: true, seq: true, senderId: true },
          });
          if (msgs.length > 0) {
            const existing = await prisma.messageReadReceipt.findMany({
              where: { userId: conn.userId, messageId: { in: msgs.map((m) => m.id) } },
              select: { messageId: true },
            });
            const seen = new Set(existing.map((r) => r.messageId));
            const fresh = msgs.filter((m) => !seen.has(m.id));
            if (fresh.length > 0) {
              await prisma.messageReadReceipt.createMany({
                data: fresh.map((m) => ({ messageId: m.id, userId: conn.userId })),
              });
            }
            // notify the senders' other connections
            const senderIds = [...new Set(msgs.map((m) => m.senderId).filter(Boolean))];
            for (const sid of senderIds) {
              this.publishToUser(sid, {
                type: "receipts",
                kind: "read",
                conversationId: data.conversationId,
                userId: conn.userId,
                uptoSeq: data.seq,
              });
            }
          }
          this.publishToConversation(data.conversationId, {
            type: "read",
            conversationId: data.conversationId,
            userId: conn.userId,
            seq: data.seq,
          }, { exceptUserId: conn.userId });
          return;
        }

        case "delivered": {
          if (!validStr(data.conversationId, 64) || !Array.isArray(data.messageIds) || data.messageIds.length === 0 || data.messageIds.length > 100) {
            return this.bad(conn, "bad_delivered_payload");
          }
          const member = await prisma.conversationMember.findFirst({
            where: { conversationId: data.conversationId, userId: conn.userId, leftAt: null, conversation: { deletedAt: null } },
          });
          if (!member) return this.bad(conn, "not_a_member");
          const ids = [...new Set(data.messageIds.filter((id) => validStr(id, 64)))];
          const msgs = await prisma.message.findMany({
            where: {
              id: { in: ids },
              conversationId: data.conversationId,
              senderId: { not: conn.userId },
              deletedAt: null,
              OR: [
                { scheduledFor: null },
                { publishedAt: { not: null } },
                { senderId: conn.userId },
              ],
            },
            select: { id: true, senderId: true },
          });
          if (msgs.length > 0) {
            const existing = await prisma.messageDeliveryReceipt.findMany({
              where: { userId: conn.userId, messageId: { in: msgs.map((m) => m.id) } },
              select: { messageId: true },
            });
            const seen = new Set(existing.map((r) => r.messageId));
            const fresh = msgs.filter((m) => !seen.has(m.id));
            if (fresh.length > 0) {
              await prisma.messageDeliveryReceipt.createMany({
                data: fresh.map((m) => ({ messageId: m.id, userId: conn.userId })),
              });
            }
            for (const m of msgs) {
              if (m.senderId) {
                this.publishToUser(m.senderId, {
                  type: "receipts",
                  kind: "delivered",
                  conversationId: data.conversationId,
                  userId: conn.userId,
                  messageId: m.id,
                });
              }
            }
          }
          return;
        }

        default:
          this.bad(conn, "unknown_event");
      }
    } catch (err) {
      log.error({ msg: "ws event handler failed", userId: conn.userId, type: data?.type, err: String(err?.message || err) });
      this.bad(conn, "server_error");
    }
  }

  bad(conn, code) {
    this.send(conn.ws, { type: "error", code });
  }

  // ---- outbound ----------------------------------------------------------------

  send(ws, event) {
    if (ws.readyState === 1) {
      try {
        ws.send(JSON.stringify(event));
      } catch { /* connection closing */ }
    }
  }

  publishToUser(userId, event) {
    const set = this.byUser.get(userId);
    if (!set) return 0;
    let n = 0;
    for (const ws of set) {
      this.send(ws, event);
      n++;
    }
    return n;
  }

  /** Fan out to all sockets subscribed to a conversation room. */
  publishToConversation(conversationId, event, opts = {}) {
    const set = this.rooms.get(conversationId);
    if (!set) return 0;
    let n = 0;
    for (const ws of set) {
      const conn = this.bySocket.get(ws);
      if (!conn) continue;
      if (opts.exceptUserId && conn.userId === opts.exceptUserId) continue;
      if (opts.exceptSocket && ws === opts.exceptSocket) continue;
      this.send(ws, event);
      n++;
    }
    return n;
  }

  /** Deliver to every connection of every member (multi-device sync). */
  async publishToMembers(conversationId, event, opts = {}) {
    const members = await prisma.conversationMember.findMany({
      where: { conversationId, leftAt: null },
      select: { userId: true },
    });
    let n = 0;
    for (const m of members) {
      if (opts.exceptUserId && m.userId === opts.exceptUserId) continue;
      n += this.publishToUser(m.userId, event);
    }
    return n;
  }

  /** Force-close every socket bound to a revoked session (other tabs/devices). */
  closeSessionSockets(sessionId) {
    let closed = 0;
    for (const [ws, conn] of [...this.bySocket]) {
      if (conn.sessionId !== sessionId) continue;
      try { ws.close(4001, "session_revoked"); } catch { /* ignore */ }
      closed++;
    }
    return closed;
  }

  /** Force-close sockets for a user (all devices, or all but one session). */
  closeUserSockets(userId, exceptSessionId) {
    const set = this.byUser.get(userId);
    if (!set) return 0;
    let closed = 0;
    for (const ws of [...set]) {
      const conn = this.bySocket.get(ws);
      if (exceptSessionId && conn?.sessionId === exceptSessionId) continue;
      try { ws.close(4001, "session_revoked"); } catch { /* ignore */ }
      closed++;
    }
    return closed;
  }

  /** Coalesce presence recomputations instead of racing overlapping DB reads. */
  scheduleBroadcastPresence() {
    this.presenceDirty = true;
    if (this.presenceRunning) return;
    this.presenceRunning = true;
    const run = async () => {
      try {
        while (this.presenceDirty) {
          this.presenceDirty = false;
          await this.broadcastPresence();
        }
      } catch (err) {
        log.warn({ msg: "presence broadcast failed", err: String(err?.message || err) });
      } finally {
        this.presenceRunning = false;
        if (this.presenceDirty) this.scheduleBroadcastPresence();
      }
    };
    void run();
  }

  /**
   * Presence respects each online user's `privacy.onlineStatus`:
   *   everyone (default) | contacts | nobody.
   * Each viewer receives only the subset of online users they may see, plus
   * themselves.
   */
  async broadcastPresence() {
    const online = [...this.byUser.keys()];
    if (online.length === 0) return;
    const [users, contactRows] = await Promise.all([
      prisma.user.findMany({
        where: { id: { in: online } },
        select: { id: true, privacyJson: true },
      }),
      prisma.contact.findMany({
        where: { OR: [{ ownerId: { in: online } }, { contactId: { in: online } }] },
        select: { ownerId: true, contactId: true },
      }),
    ]);
    const privacy = new Map(users.map((u) => [u.id, parseJsonObject(u.privacyJson)]));
    const contactPairs = new Set();
    for (const row of contactRows) {
      contactPairs.add(`${row.ownerId}:${row.contactId}`);
      contactPairs.add(`${row.contactId}:${row.ownerId}`);
    }
    for (const [viewerId, sockets] of this.byUser) {
      const visible = online.filter((subjectId) => {
        if (subjectId === viewerId) return true;
        const setting = privacy.get(subjectId)?.onlineStatus ?? "everyone";
        if (setting === "everyone") return true;
        if (setting === "contacts") return contactPairs.has(`${viewerId}:${subjectId}`);
        return false;
      });
      const payload = JSON.stringify({ type: "presence", online: visible });
      for (const ws of sockets) {
        if (ws.readyState === 1) {
          try { ws.send(payload); } catch { /* ignore */ }
        }
      }
    }
  }

  isOnline(userId) {
    return this.byUser.has(userId);
  }

  onlineUserIds() {
    return [...this.byUser.keys()];
  }

  /** Close every connection during graceful shutdown. */
  closeAll(reason = "server_shutdown") {
    let closed = 0;
    for (const ws of [...this.bySocket.keys()]) {
      try {
        ws.close(1001, reason);
      } catch { /* ignore */ }
      closed++;
    }
    return closed;
  }
}

// ---- global singleton + upgrade auth ------------------------------------------------

let hubInstance = null;

export function attachHub() {
  if (!hubInstance) {
    hubInstance = new Hub();
    globalThis.__novaHub = hubInstance;
  }
  return hubInstance;
}

export function getHub() {
  return globalThis.__novaHub ?? null;
}


// Heartbeat: terminate dead connections (half-open sockets behind proxies).
setInterval(() => {
  if (!hubInstance) return;
  for (const ws of hubInstance.bySocket.keys()) {
    if (ws.isAlive === false) {
      try { ws.terminate(); } catch { /* ignore */ }
      continue;
    }
    ws.isAlive = false;
    try { ws.ping(); } catch { /* ignore */ }
  }
}, 30000).unref();
