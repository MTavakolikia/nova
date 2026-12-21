/**
 * Bridge between the Next.js runtime (route handlers, server actions) and the
 * WebSocket hub living on globalThis (attached by server.js — see
 * server/ws/hub.mjs). All publishes are best-effort: the database is the
 * source of truth; WS is a delivery accelerator. When the hub is absent
 * (e.g. during build), these helpers are no-ops.
 */

export interface WsHub {
  publishToUser(userId: string, event: Record<string, unknown>): number;
  publishToConversation(conversationId: string, event: Record<string, unknown>, opts?: { exceptUserId?: string; exceptSocket?: unknown }): number;
  publishToMembers(conversationId: string, event: Record<string, unknown>, opts?: { exceptUserId?: string }): Promise<number>;
  isOnline(userId: string): boolean;
  onlineUserIds(): string[];
  stats(): { connections: number; users: number; rooms: number; uptimeSec: number };
  /** Force-close sockets bound to a revoked session. */
  closeSessionSockets(sessionId: string): number;
  /** Force-close all sockets for a user, optionally preserving one session. */
  closeUserSockets(userId: string, exceptSessionId?: string): number;
  /** Recompute and push presence after privacy changes. */
  scheduleBroadcastPresence(): void;
}

export function getHub(): WsHub | null {
  return (globalThis as { __novaHub?: WsHub }).__novaHub ?? null;
}
