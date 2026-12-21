"use client";

import { useState } from "react";
import { MoreVertical, Link2, Volume2, VolumeX, Archive, LogOut, UserMinus, Crown, Shield, Loader2 } from "lucide-react";
import { api } from "@/lib/api";
import { useSessionStore } from "@/stores/session-store";
import { t } from "@/lib/i18n";
import { useQueryClient } from "@tanstack/react-query";
import { useConversationDetail, type ConversationDetail } from "@/hooks/use-app-data";
import { cn } from "@/lib/utils";

/** Conversation context menu: invites, members, mute, archive, leave. */
export function ConversationMenu({ detail, onLeave }: { detail: ConversationDetail; onLeave: () => void }) {
  const locale = useSessionStore((s) => s.locale);
  const [open, setOpen] = useState(false);
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const queryClient = useQueryClient();
  const convId = detail.conversation.id;
  const isAdmin = detail.me.role === "OWNER" || detail.me.role === "ADMIN";
  const isGroup = detail.conversation.type === "GROUP" || detail.conversation.type === "CHANNEL";

  async function createInvite() {
    setPending(true);
    try {
      const res = await api.post<{ invite: { url: string } }>(`/api/conversations/${convId}/invite`, { expiresInHours: 24 * 7 });
      setInviteUrl(res.invite.url);
    } finally {
      setPending(false);
    }
  }

  async function toggleMute() {
    await api.put(`/api/conversations/${convId}`, { muted: !detail.me.muted });
    queryClient.invalidateQueries({ queryKey: ["conversation", convId] });
    queryClient.invalidateQueries({ queryKey: ["conversations"] });
    setOpen(false);
  }

  async function toggleArchive() {
    await api.put(`/api/conversations/${convId}`, { archived: !detail.me.archived });
    queryClient.invalidateQueries({ queryKey: ["conversations"] });
    setOpen(false);
  }

  async function leave() {
    await api.delete(`/api/conversations/${convId}`);
    queryClient.invalidateQueries({ queryKey: ["conversations"] });
    setOpen(false);
    onLeave();
  }

  return (
    <div className="relative">
      <button type="button" onClick={() => setOpen((v) => !v)} className="rounded-lg p-2 text-secondary hover:bg-tertiary" aria-label="Conversation menu">
        <MoreVertical className="h-5 w-5" />
      </button>
      {open && (
        <div className="absolute end-0 top-11 z-20 w-64 rounded-xl bg-app p-2 shadow-xl border border-app" onMouseLeave={() => setOpen(false)}>
          {isGroup && (
            <>
              <p className="px-2 py-1 text-xs font-semibold text-secondary">{t(locale, "members")}</p>
              <div className="nova-scroll mb-1 max-h-40 overflow-y-auto">
                {detail.members.map((m) => (
                  <div key={m.id} className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-sm">
                    <span className="truncate text-main">{m.user.displayName}</span>
                    <span className="text-xs text-secondary">
                      {m.role === "OWNER" ? <Crown className="h-3.5 w-3.5 text-amber-500" /> : m.role === "ADMIN" ? <Shield className="h-3.5 w-3.5 text-accent" /> : null}
                    </span>
                    {isAdmin && m.role !== "OWNER" && m.user.id !== detail.me.role && (
                      <button
                        type="button"
                        title="Remove"
                        onClick={async () => {
                          await api.delete(`/api/conversations/${convId}/members`, { userId: m.user.id });
                          queryClient.invalidateQueries({ queryKey: ["conversation", convId] });
                        }}
                        className="text-secondary hover:text-danger"
                      >
                        <UserMinus className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
              {isAdmin && (
                <button type="button" onClick={createInvite} className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-sm hover:bg-tertiary">
                  {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link2 className="h-4 w-4" />} {t(locale, "inviteLink")}
                </button>
              )}
            </>
          )}
          {inviteUrl && (
            <p className="mb-1 break-all rounded-lg bg-secondary px-2 py-1.5 text-xs text-secondary">{inviteUrl}</p>
          )}
          <button type="button" onClick={toggleMute} className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-sm hover:bg-tertiary">
            {detail.me.muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
            {detail.me.muted ? t(locale, "unmute") : t(locale, "mute")}
          </button>
          <button type="button" onClick={toggleArchive} className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-sm hover:bg-tertiary">
            <Archive className="h-4 w-4" />
            {detail.me.archived ? t(locale, "unarchive") : t(locale, "archive")}
          </button>
          {detail.conversation.type !== "SAVED" && (
            <button type="button" onClick={leave} className={cn("flex w-full items-center gap-2 rounded-lg px-2 py-2 text-sm hover:bg-tertiary text-danger")}>
              <LogOut className="h-4 w-4" /> {t(locale, "leave")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

void useConversationDetail;
