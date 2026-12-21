"use client";

import { FormEvent, useMemo, useState } from "react";
import { Plus, Search, Menu } from "lucide-react";
import { useSessionStore } from "@/stores/session-store";
import { t } from "@/lib/i18n";
import { initialsOf, avatarGradient, cn, truncate } from "@/lib/utils";
import { useConversations, type ChatSummary } from "@/hooks/use-app-data";
import { NewChatDialog } from "./new-chat-dialog";
import type { NavSection } from "./workspace";

const FILTER_FOR_SECTION: Partial<Record<NavSection, string>> = {
  all: "all",
  private: "private",
  groups: "groups",
  channels: "channels",
  saved: "all",
};

export function ChatList({
  section,
  activeChat,
  onOpenChat,
  onNewContacts,
}: {
  section: NavSection;
  activeChat: string | null;
  onOpenChat: (id: string) => void;
  onNewContacts: () => void;
}) {
  const locale = useSessionStore((s) => s.locale);
  const [query, setQuery] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [newDialog, setNewDialog] = useState<null | "chat" | "group" | "channel">(null);
  const filter = FILTER_FOR_SECTION[section] ?? "all";
  const { data, isLoading } = useConversations(showArchived ? "archived" : filter);

  const chats = useMemo(() => {
    const list = data?.conversations ?? [];
    const q = query.trim().toLowerCase();
    let out = q
      ? list.filter(
          (c) =>
            (c.title ?? "").toLowerCase().includes(q) ||
            (c.peer?.username ?? "").toLowerCase().includes(q) ||
            (c.lastMessage?.snippet ?? "").toLowerCase().includes(q)
        )
      : list;
    if (section === "saved") out = out.filter((c) => c.type === "SAVED");
    if (!showArchived) out = out.filter((c) => !c.archived);
    return out;
  }, [data, query, section, showArchived]);

  const title =
    section === "saved" ? t(locale, "saved") : showArchived ? t(locale, "archive") : t(locale, section === "all" ? "allChats" : (section as "privateMessages" | "groups" | "channels"));

  function onNewSubmit(e: FormEvent) {
    e.preventDefault();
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
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute inset-y-0 start-3 my-auto h-4 w-4 text-secondary" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t(locale, "search")}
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

      <div className="px-3 pb-2">
        <button type="button" onClick={() => setShowArchived((v) => !v)} className="text-xs text-secondary hover:text-main">
          {showArchived ? "← " + t(locale, "allChats") : t(locale, "archive")}
        </button>
      </div>

      <div className="nova-scroll flex-1 overflow-y-auto px-2 pb-2">
        {isLoading && <div className="px-3 py-6 text-sm text-secondary">…</div>}
        {!isLoading && chats.length === 0 && (
          <div className="px-3 py-6 text-sm text-secondary">{t(locale, "noChats")}</div>
        )}
        {chats.map((chat) => (
          <ChatListItem key={chat.id} chat={chat} active={chat.id === activeChat} onClick={() => onOpenChat(chat.id)} />
        ))}
      </div>

      <form onSubmit={onNewSubmit} className="hidden" aria-hidden="true" />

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
  const locale = useSessionStore((s) => s.locale);
  const name = chat.title ?? "…";
  const isPrivate = chat.type === "PRIVATE";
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
          <img src={`/api/files/${chat.avatarFileId}?inline=1`} alt={name} className="h-full w-full rounded-full object-cover" />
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
            {chat.type === "CHANNEL" ? "📣 " : chat.type === "GROUP" ? "👥 " : ""}
            {truncate(chat.lastMessage?.snippet ?? "", 40)}
          </span>
          {chat.pinnedMessage && <span title={truncate(chat.pinnedMessage.snippet, 60)}>📌</span>}
        </div>
      </div>
      {isPrivate && chat.peer?.statusText ? null : null}
      {locale === "fa" ? null : null}
    </button>
  );
}
