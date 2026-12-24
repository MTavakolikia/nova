"use client";

import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Plus, Search, Menu, Users, Radio, Megaphone, Pin, Bookmark, ShieldCheck } from "lucide-react";
import { api } from "@/lib/api";
import { useSessionStore } from "@/stores/session-store";
import { t } from "@/lib/i18n";
import { initialsOf, avatarGradient, cn, truncate } from "@/lib/utils";
import { useConversations, useGlobalSearch, type ChatSummary } from "@/hooks/use-app-data";
import { NewChatDialog } from "./new-chat-dialog";
import type { NavSection } from "./workspace";

const FILTER_FOR_SECTION: Partial<Record<NavSection, string>> = {
  all: "all",
  private: "private",
  groups: "groups",
  channels: "channels",
  saved: "all",
};

const TITLE_FOR_SECTION: Partial<Record<NavSection, Parameters<typeof t>[1]>> = {
  all: "allChats",
  private: "privateMessages",
  groups: "groups",
  channels: "channels",
  saved: "saved",
  contacts: "contacts",
  calls: "calls",
  ai: "aiAssistant",
  settings: "settings",
  admin: "admin",
};

export function ChatList({
  section,
  activeChat,
  onOpenChat,
  onNewContacts,
  onOpenAdmin,
}: {
  section: NavSection;
  activeChat: string | null;
  onOpenChat: (id: string) => void;
  onNewContacts: () => void;
  onOpenAdmin?: () => void;
}) {
  const locale = useSessionStore((s) => s.locale);
  const currentUserId = useSessionStore((s) => s.user?.id);
  const isSuperAdmin = useSessionStore((s) => s.user?.role === "SUPER_ADMIN");
  const queryClient = useQueryClient();
  const [query, setQuery] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [newDialog, setNewDialog] = useState<null | "chat" | "group" | "channel">(null);
  const [searchPending, setSearchPending] = useState(false);
  const filter = FILTER_FOR_SECTION[section] ?? "all";
  const { data, isLoading } = useConversations(showArchived ? "archived" : filter);
  const trimmed = query.trim();
  const { data: globalResults } = useGlobalSearch(trimmed);

  const chats = useMemo(() => {
    if (section === "calls" || section === "contacts") return [];
    const list = data?.conversations ?? [];
    const q = trimmed.toLowerCase();
    let out = q
      ? list.filter(
          (c) =>
            (c.title ?? "").toLowerCase().includes(q) ||
            (c.peer?.username ?? "").toLowerCase().includes(q) ||
            (c.peer?.displayName ?? "").toLowerCase().includes(q) ||
            (c.lastMessage?.snippet ?? "").toLowerCase().includes(q)
        )
      : list;
    if (section === "saved") out = out.filter((c) => c.type === "SAVED");
    if (!showArchived) out = out.filter((c) => !c.archived);
    return out;
  }, [data, trimmed, section, showArchived]);

  const title = showArchived ? t(locale, "archive") : t(locale, TITLE_FOR_SECTION[section] ?? "allChats");
  const people = (globalResults?.users ?? []).filter((u) => u.id !== currentUserId);
  const messageHits = globalResults?.messages ?? [];

  async function openPerson(userId: string) {
    if (searchPending) return;
    setSearchPending(true);
    try {
      const res = await api.post<{ conversationId: string }>("/api/conversations", {
        type: "PRIVATE",
        peerUserId: userId,
      });
      await queryClient.invalidateQueries({ queryKey: ["conversations"] });
      setQuery("");
      onOpenChat(res.conversationId);
    } finally {
      setSearchPending(false);
    }
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 px-3 py-3">
        <button
          type="button"
          onClick={onNewContacts}
          className="md:hidden rounded-lg p-2 text-secondary hover:bg-tertiary"
          aria-label="Menu"
        >
          <Menu className="h-5 w-5" />
        </button>
        {isSuperAdmin && onOpenAdmin && (
          <button
            type="button"
            onClick={onOpenAdmin}
            className="md:hidden rounded-lg p-2 text-secondary hover:bg-tertiary"
            aria-label={t(locale, "admin")}
            title={t(locale, "admin")}
          >
            <ShieldCheck className="h-5 w-5" />
          </button>
        )}
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute inset-y-0 start-3 my-auto h-4 w-4 text-secondary" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t(locale, "search")}
            aria-label={t(locale, "searchMessages")}
            className="w-full rounded-full bg-tertiary px-9 py-2 text-sm text-main outline-none focus:ring-2 focus:ring-accent/30"
          />
        </div>
        <button
          type="button"
          onClick={() => setNewDialog("chat")}
          className="rounded-full bg-accent p-2 text-white hover:opacity-90"
          aria-label={t(locale, "newConversation")}
        >
          <Plus className="h-5 w-5" />
        </button>
      </div>

      {section !== "calls" && section !== "contacts" && (
        <div className="flex items-center justify-between px-3 pb-2">
          <span className="text-xs font-semibold text-secondary">{title}</span>
          <button type="button" onClick={() => setShowArchived((v) => !v)} className="text-xs text-secondary hover:text-main">
            {showArchived ? t(locale, "allChats") : t(locale, "archive")}
          </button>
        </div>
      )}
      {(section === "calls" || section === "contacts") && (
        <div className="px-3 pb-2 text-xs font-semibold text-secondary">{title}</div>
      )}

      <div className="nova-scroll flex-1 overflow-y-auto px-2 pb-2">
        {trimmed.length >= 2 && people.length > 0 && (
          <div className="mb-2">
            <p className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-secondary">{t(locale, "people")}</p>
            {people.map((u) => (
              <button
                key={u.id}
                type="button"
                disabled={searchPending}
                onClick={() => void openPerson(u.id)}
                className="mb-0.5 flex w-full items-center gap-3 rounded-xl px-3 py-2 text-start hover:bg-tertiary"
              >
                <div className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br text-xs font-semibold text-white", avatarGradient(u.id))}>
                  {initialsOf(u.displayName)}
                </div>
                <div className="min-w-0">
                  <p className="truncate text-sm text-main">{u.displayName}</p>
                  <p className="truncate text-xs text-secondary">@{u.username}</p>
                </div>
              </button>
            ))}
          </div>
        )}

        {trimmed.length >= 2 && messageHits.length > 0 && (
          <div className="mb-2">
            <p className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-secondary">{t(locale, "messagesLabel")}</p>
            {messageHits.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => onOpenChat(m.conversationId)}
                className="mb-0.5 block w-full rounded-xl px-3 py-2 text-start hover:bg-tertiary"
              >
                <p className="truncate text-xs font-medium text-accent">{m.conversationTitle ?? t(locale, "privateMessages")}</p>
                <p className="truncate text-sm text-main">{m.snippet}</p>
                <p className="truncate text-xs text-secondary">{m.sender?.displayName ?? ""}</p>
              </button>
            ))}
          </div>
        )}

        {isLoading && <div className="px-3 py-6 text-sm text-secondary">…</div>}
        {!isLoading && chats.length === 0 && (
          <div className="px-3 py-6 text-sm text-secondary">
            {section === "calls" ? t(locale, "callsUnavailable") : section === "contacts" ? t(locale, "contacts") : t(locale, "noChats")}
          </div>
        )}
        {chats.map((chat) => (
          <ChatListItem key={chat.id} chat={chat} active={chat.id === activeChat} onClick={() => onOpenChat(chat.id)} />
        ))}
      </div>

      <NewChatDialog
        kind={newDialog}
        onClose={() => setNewDialog(null)}
        onOpenChat={(id) => {
          setNewDialog(null);
          onOpenChat(id);
        }}
      />
    </div>
  );
}

function ChatListItem({ chat, active, onClick }: { chat: ChatSummary; active: boolean; onClick: () => void }) {
  const name = chat.title ?? chat.peer?.displayName ?? "Unknown";
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "mb-0.5 flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-start transition-colors",
        active ? "bg-accent text-white" : "hover:bg-tertiary"
      )}
    >
      <div
        className={cn(
          "relative flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-gradient-to-br text-sm font-semibold text-white",
          avatarGradient(chat.id)
        )}
      >
        {chat.avatarFileId ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={`/api/files/${chat.avatarFileId}?inline=1`} alt={name} className="h-full w-full rounded-full object-cover" />
        ) : chat.type === "SAVED" ? (
          <Bookmark className="h-4 w-4" />
        ) : chat.type === "GROUP" ? (
          <Users className="h-4 w-4" />
        ) : chat.type === "CHANNEL" ? (
          <Megaphone className="h-4 w-4" />
        ) : (
          initialsOf(name)
        )}
        {chat.muted && <span className="absolute -bottom-0.5 -end-0.5 h-3 w-3 rounded-full border-2 border-app bg-amber-400" />}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-sm font-medium">{name}</span>
          {chat.unreadCount > 0 && (
            <span className={cn("rounded-full px-2 py-0.5 text-xs font-semibold", active ? "bg-white text-accent" : "bg-accent text-white")}>
              {chat.unreadCount > 99 ? "99+" : chat.unreadCount}
            </span>
          )}
        </div>
        <div className={cn("mt-0.5 flex items-center justify-between gap-2 text-xs", active ? "text-white/80" : "text-secondary")}>
          <span className="truncate">
            {chat.type === "CHANNEL" ? <Radio className="me-1 inline h-3 w-3" /> : chat.type === "GROUP" ? <Users className="me-1 inline h-3 w-3" /> : null}
            {truncate(chat.lastMessage?.snippet ?? "", 40)}
          </span>
          {chat.pinnedMessage && (
            <span title={truncate(chat.pinnedMessage.snippet, 60)}>
              <Pin className="h-3 w-3" />
            </span>
          )}
        </div>
      </div>
    </button>
  );
}
