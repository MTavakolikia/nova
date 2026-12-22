"use client";

import { useEffect, useRef } from "react";
import { useRealtimeStore } from "@/stores/session-store";

export type WsEventHandler = (event: Record<string, unknown>) => void;

interface WsManager {
  handlers: Set<WsEventHandler>;
  socket: WebSocket | null;
  send: (event: Record<string, unknown>) => void;
}

const g = globalThis as unknown as { __novaWs?: WsManager };

/**
 * Singleton WS connection shared by every component. Handles:
 *  - reconnect with exponential backoff + jitter
 *  - heartbeats (keepalive through proxies)
 *  - queuing outbound events until the socket is OPEN (so subscribe/read/
 *    typing events sent during initial connect are never dropped)
 *  - room subscription bookkeeping (re-subscribes after reconnect)
 *  - delivery ACKs for received messages (delivered receipts)
 */
function getManager(): WsManager {
  if (g.__novaWs) return g.__novaWs;
  const manager: WsManager = {
    handlers: new Set(),
    socket: null,
    send(event) {
      manager.send(event);
    },
  };

  let attempts = 0;
  let heartbeat: ReturnType<typeof setInterval> | null = null;
  let closedForAuth = false;
  const subscribedRooms = new Set<string>();
  const lastSeenSeqs = new Map<string, number>(); // conversationId -> last seq acked
  const pending: Array<Record<string, unknown>> = [];
  const MAX_PENDING = 200;

  function rawSend(event: Record<string, unknown>) {
    if (manager.socket?.readyState === WebSocket.OPEN) {
      manager.socket.send(JSON.stringify(event));
      return true;
    }
    return false;
  }

  function connect() {
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
    manager.socket = ws;

    ws.onopen = () => {
      attempts = 0;
      // Re-subscribe to previously joined rooms (multi-device sync)
      for (const roomId of subscribedRooms) {
        ws.send(JSON.stringify({ type: "subscribe", conversationId: roomId }));
      }
      // Flush events queued while the socket was connecting/reconnecting.
      const queued = pending.splice(0, pending.length);
      for (const event of queued) {
        ws.send(JSON.stringify(event));
      }
      heartbeat = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "heartbeat" }));
        }
      }, 25000);
    };

    ws.onmessage = (raw) => {
      let event: Record<string, unknown>;
      try {
        event = JSON.parse(raw.data);
      } catch {
        return;
      }
      const type = event["type"];
      const rt = useRealtimeStore.getState();
      if (type === "presence" && Array.isArray(event["online"])) {
        rt.setPresence(event["online"] as string[]);
        return;
      }
      if (type === "typing" && typeof event["conversationId"] === "string") {
        rt.setTyping(event["conversationId"] as string);
        return;
      }
      if (type === "message:new") {
        const message = event["message"] as { id: string; conversationId: string; seq: number; sender?: { id: string } } | undefined;
        // Delivery ACK: acknowledge receipt of messages from others.
        if (message && typeof message.seq === "number" && message.sender?.id) {
          lastSeenSeqs.set(message.conversationId, message.seq);
          manager.send({
            type: "delivered",
            conversationId: message.conversationId,
            messageIds: [message.id],
          });
        }
      }
      for (const handler of manager.handlers) {
        try {
          handler(event);
        } catch (err) {
          console.error("ws handler error", err);
        }
      }
    };

    ws.onclose = (ev) => {
      if (heartbeat) clearInterval(heartbeat);
      heartbeat = null;
      if (manager.socket === ws) manager.socket = null;
      for (const handler of manager.handlers) {
        try {
          handler({ type: "ws:closed" });
        } catch { /* noop */ }
      }
      // 4001 = auth failure; do not loop on unauthorized sockets
      if (ev.code === 4001) {
        closedForAuth = true;
        pending.length = 0;
        return;
      }
      // Exponential backoff with jitter: 1s, 2s, 4s ... capped at 30s
      const delay = Math.min(30000, 1000 * 2 ** attempts) * (0.5 + Math.random() * 0.5);
      attempts += 1;
      setTimeout(connect, delay);
    };

    ws.onerror = () => {
      try { ws.close(); } catch { /* noop */ }
    };
  }

  // Wrap send with room bookkeeping + outbound queueing.
  manager.send = (event) => {
    if (event["type"] === "subscribe" && typeof event["conversationId"] === "string") {
      subscribedRooms.add(event["conversationId"] as string);
      // catch up on read position
      const seq = lastSeenSeqs.get(event["conversationId"] as string);
      if (seq) {
        const readEvent = { type: "read", conversationId: event["conversationId"], seq };
        if (!rawSend(readEvent) && !closedForAuth) pending.push(readEvent);
      }
    }
    if (event["type"] === "unsubscribe" && typeof event["conversationId"] === "string") {
      subscribedRooms.delete(event["conversationId"] as string);
    }
    if (rawSend(event)) return;
    if (closedForAuth) return;
    // Queue until the socket opens; drop oldest if a caller floods.
    if (pending.length >= MAX_PENDING) pending.shift();
    pending.push(event);
  };

  g.__novaWs = manager;
  connect();
  return manager;
}

/** Subscribe a component to WS events. */
export function useWsEvents(handler: WsEventHandler): void {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    const manager = getManager();
    const fn: WsEventHandler = (event) => ref.current(event);
    manager.handlers.add(fn);
    return () => {
      manager.handlers.delete(fn);
    };
  }, []);
}

export function getWs(): WsManager {
  return getManager();
}
