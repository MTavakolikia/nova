"use client";

import { useState } from "react";
import { MoreVertical, Link2, Volume2, VolumeX, Archive, LogOut, UserMinus, Crown, Shield, Loader2, Flag, ShieldOff, CheckSquare, CalendarClock } from "lucide-react";
import { api } from "@/lib/api";
import { useSessionStore } from "@/stores/session-store";
import { t } from "@/lib/i18n";
import { useQueryClient } from "@tanstack/react-query";
import type { ConversationDetail } from "@/hooks/use-app-data";
import { cn } from "@/lib/utils";

/** Conversation context menu: invites, members, mute, archive, leave. */
export function ConversationMenu({
  detail,
  onLeave,
  onSelectMessages,
  selecting = false,
  onOpenScheduled,
}: {
  detail: ConversationDetail;
  onLeave: () => void;
  onSelectMessages?: () => void;
  selecting?: boolean;
  onOpenScheduled?: () => void;
}) {
  const locale = useSessionStore((s) => s.locale);
  const meId = useSessionStore((s) => s.user?.id);
  const [open, setOpen] = useState(false);
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const convId = detail.conversation.id;
  const isAdmin = detail.me.role === "OWNER" || detail.me.role === "ADMIN";
  const isGroup = detail.conversation.type === "GROUP" || detail.conversation.type === "CHANNEL";

  function refreshDetail() {
    queryClient.invalidateQueries({ queryKey: ["conversation", convId] });
    queryClient.invalidateQueries({ queryKey: ["conversations"] });
  }

  async function run(action: () => Promise<void>) {
    setError(null);
    setPending(true);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : t(locale, "errorGeneric"));
    } finally {
      setPending(false);
    }
  }

  async function createInvite() {
    await run(async () => {
      const res = await api.post<{ invite: { url: string } }>(`/api/conversations/${convId}/invite`, { expiresInHours: 24 * 7 });
      setInviteUrl(res.invite.url);
    });
  }

  async function toggleMute() {
    await run(async () => {
      await api.put(`/api/conversations/${convId}`, { muted: !detail.me.muted });
      refreshDetail();
      setOpen(false);
    });
  }

  async function toggleArchive() {
    await run(async () => {
      await api.put(`/api/conversations/${convId}`, { archived: !detail.me.archived });
      refreshDetail();
      setOpen(false);
    });
  }

  async function leave() {
    await run(async () => {
      await api.delete(`/api/conversations/${convId}`);
      queryClient.invalidateQueries({ queryKey: ["conversations"] });
      setOpen(false);
      onLeave();
    });
  }

  async function removeMember(userId: string) {
    await run(async () => {
      await api.delete(`/api/conversations/${convId}/members`, { userId });
      refreshDetail();
    });
  }

  async function toggleRole(userId: string, currentRole: string) {
    const demoteRole = detail.conversation.type === "CHANNEL" ? "SUBSCRIBER" : "MEMBER";
    const nextRole = currentRole === "ADMIN" ? demoteRole : "ADMIN";
    await run(async () => {
      await api.patch(`/api/conversations/${convId}/members`, { userId, role: nextRole });
      refreshDetail();
    });
  }

  async function reportConversation() {
    await run(async () => {
      await api.post("/api/contacts", {
        action: "report",
        targetType: "CONVERSATION",
        targetId: convId,
        reason: "Reported conversation",
      });
      setFeedback(t(locale, "reported"));
    });
  }

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="rounded-full p-2 text-secondary transition-colors hover:bg-tertiary hover:text-main"
        aria-label="Conversation menu"
        aria-haspopup="menu"
        aria-expanded={open}
        title="Conversation menu"
      >
        <MoreVertical className="h-5 w-5" />
      </button>
      {open && (
        <div
          role="menu"
          aria-label="Conversation menu"
          className="absolute end-0 top-11 z-20 w-72 rounded-xl bg-app p-2 shadow-xl border border-app"
        >
          {onSelectMessages && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onSelectMessages();
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-sm hover:bg-tertiary"
            >
              <CheckSquare className="h-4 w-4" aria-hidden="true" />
              {selecting ? t(locale, "cancelSelection") : t(locale, "selectMessages")}
            </button>
          )}
          {onOpenScheduled && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onOpenScheduled();
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-sm hover:bg-tertiary"
            >
              <CalendarClock className="h-4 w-4" aria-hidden="true" />
              Scheduled messages
            </button>
          )}
          {(onSelectMessages || onOpenScheduled) && <div className="my-1 h-px bg-[var(--border)]" />}
          {isGroup && (
            <>
              <p className="px-2 py-1 text-xs font-semibold text-secondary">{t(locale, "members")}</p>
              <div className="nova-scroll mb-1 max-h-48 overflow-y-auto">
                {detail.members.map((m) => {
                  const canManage = isAdmin && m.user.id !== meId;
                  return (
                    <div key={m.id} className="flex items-center justify-between gap-1 rounded-lg px-2 py-1.5 text-sm hover:bg-secondary">
                      <span className="min-w-0 flex-1 truncate text-main">{m.user.displayName}</span>
                      <span className="text-xs text-secondary" title={m.role}>
                        {m.role === "OWNER" ? <Crown className="h-3.5 w-3.5 text-amber-500" /> : m.role === "ADMIN" ? <Shield className="h-3.5 w-3.5 text-accent" /> : null}
                      </span>
                      {canManage && m.role !== "OWNER" && (
                        <>
                          <button
                            type="button"
                            title={m.role === "ADMIN" ? "Revoke admin" : "Make admin"}
                            aria-label={m.role === "ADMIN" ? "Revoke admin" : "Make admin"}
                            disabled={pending}
                            onClick={() => void toggleRole(m.user.id, m.role)}
                            className="text-secondary hover:text-accent disabled:opacity-40"
                          >
                            {m.role === "ADMIN" ? <ShieldOff className="h-3.5 w-3.5" /> : <Shield className="h-3.5 w-3.5" />}
                          </button>
                          {isAdmin && (
                            <button
                              type="button"
                              title={t(locale, "removeMember")}
                              aria-label={`${t(locale, "removeMember")} ${m.user.displayName}`}
                              disabled={pending}
                              onClick={() => void removeMember(m.user.id)}
                              className="text-secondary hover:text-danger disabled:opacity-40"
                            >
                              <UserMinus className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
              {isAdmin && (
                <button type="button" onClick={() => void createInvite()} className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-sm hover:bg-tertiary">
                  {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link2 className="h-4 w-4" />} {t(locale, "inviteLink")}
                </button>
              )}
            </>
          )}
          {inviteUrl && (
            <p className="mb-1 break-all rounded-lg bg-secondary px-2 py-1.5 text-xs text-secondary" data-testid="invite-url">{inviteUrl}</p>
          )}
          <button type="button" disabled={pending} onClick={() => void toggleMute()} className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-sm hover:bg-tertiary disabled:opacity-40">
            {detail.me.muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
            {detail.me.muted ? t(locale, "unmute") : t(locale, "mute")}
          </button>
          <button type="button" disabled={pending} onClick={() => void toggleArchive()} className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-sm hover:bg-tertiary disabled:opacity-40">
            <Archive className="h-4 w-4" />
            {detail.me.archived ? t(locale, "unarchive") : t(locale, "archive")}
          </button>
          <button type="button" disabled={pending} onClick={() => void reportConversation()} className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-sm hover:bg-tertiary disabled:opacity-40">
            <Flag className="h-4 w-4" /> {t(locale, "report")}
          </button>
          {detail.conversation.type !== "SAVED" && (
            <button type="button" disabled={pending} onClick={() => void leave()} className={cn("flex w-full items-center gap-2 rounded-lg px-2 py-2 text-sm hover:bg-tertiary text-danger disabled:opacity-40")}>
              <LogOut className="h-4 w-4" /> {t(locale, "leave")}
            </button>
          )}
          {feedback && <p role="status" className="px-2 py-1 text-xs text-accent">{feedback}</p>}
          {error && <p role="alert" className="px-2 py-1 text-xs text-danger">{error}</p>}
        </div>
      )}
    </div>
  );
}
