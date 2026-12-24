"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  Plus, Search, Menu, Users, Radio, Megaphone, Pin, Bookmark, ShieldCheck, FolderPlus,
  MoreHorizontal, Folder, Archive, Volume2, VolumeX, Check, Trash2,
} from "lucide-react";
import { api } from "@/lib/api";
import { Modal } from "@/components/ui/modal";
import { useSessionStore } from "@/stores/session-store";
import { t } from "@/lib/i18n";
import { initialsOf, avatarGradient, cn, truncate } from "@/lib/utils";
import {
  useConversations, useGlobalSearch, useFolders, useCreateFolder, useDeleteFolder,
  type ChatFolder, type ChatSummary,
} from "@/hooks/use-app-data";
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
  const [activeFolderId, setActiveFolderId] = useState<string | null>(null);
  const [folderDialogOpen, setFolderDialogOpen] = useState(false);
  const [folderName, setFolderName] = useState("");
  const [folderError, setFolderError] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const filter = FILTER_FOR_SECTION[section] ?? "all";
  const { data, isLoading } = useConversations(showArchived ? "archived" : filter);
  const { data: foldersData } = useFolders();
  const folders = foldersData?.folders ?? [];
  const activeFolder = activeFolderId && folders.some((f) => f.id === activeFolderId) ? activeFolderId : null;
  const createFolder = useCreateFolder();
  const deleteFolder = useDeleteFolder();
  const trimmed = query.trim();
  const { data: globalResults } = useGlobalSearch(trimmed);

  // Cmd/Ctrl+K focuses the chat search from anywhere in the workspace.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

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
    if (activeFolder) out = out.filter((c) => c.folderId === activeFolder);
    return [...out].sort((a, b) => {
      const pin = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
      if (pin !== 0) return pin;
      return (b.lastMessageAt ?? "").localeCompare(a.lastMessageAt ?? "");
    });
  }, [data, trimmed, section, showArchived, activeFolder]);

  const activeFolderObj = activeFolder ? folders.find((f) => f.id === activeFolder) ?? null : null;
  const title = showArchived
    ? t(locale, "archive")
    : activeFolderObj
      ? `${activeFolderObj.emoji} ${activeFolderObj.name}`
      : t(locale, TITLE_FOR_SECTION[section] ?? "allChats");
  const people = (globalResults?.users ?? []).filter((u) => u.id !== currentUserId);
  const messageHits = globalResults?.messages ?? [];
  const showFolderBar = section !== "calls" && section !== "contacts";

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

  async function submitFolder() {
    const name = folderName.trim();
    if (!name) {
      setFolderError(t(locale, "folderName"));
      return;
    }
    setFolderError(null);
    try {
      await createFolder.mutateAsync({ name });
      setFolderName("");
      setFolderDialogOpen(false);
    } catch (err) {
      setFolderError(err instanceof Error ? err.message : t(locale, "errorGeneric"));
    }
  }

  async function removeFolder(id: string) {
    setFolderError(null);
    try {
      await deleteFolder.mutateAsync(id);
      if (activeFolderId === id) setActiveFolderId(null);
    } catch (err) {
      setFolderError(err instanceof Error ? err.message : t(locale, "errorGeneric"));
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 px-3 pb-2 pt-3">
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
            ref={searchRef}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t(locale, "search")}
            aria-label={t(locale, "searchMessages")}
            className="w-full rounded-full border border-app bg-secondary px-9 py-2 text-sm text-main outline-none transition-colors focus:border-accent/40 focus:bg-app focus:ring-2 focus:ring-accent/20"
          />
        </div>
        <button
          type="button"
          onClick={() => setNewDialog("chat")}
          className="rounded-full bg-accent p-2 text-white shadow-sm transition-opacity hover:opacity-90"
          aria-label={t(locale, "newConversation")}
        >
          <Plus className="h-5 w-5" />
        </button>
      </div>

      {showFolderBar && (
        <div className="flex items-center gap-1 overflow-x-auto px-3 pb-2" aria-label={t(locale, "folders")}>
          <button
            type="button"
            onClick={() => setActiveFolderId(null)}
            aria-pressed={!activeFolder}
            className={cn(
              "shrink-0 rounded-full px-2.5 py-1 text-xs font-medium transition-colors",
              !activeFolder ? "bg-accent text-white" : "bg-tertiary text-secondary hover:text-main"
            )}
          >
            {t(locale, "all")}
          </button>
          {folders.map((folder) => (
            <button
              key={folder.id}
              type="button"
              onClick={() => setActiveFolderId(folder.id)}
              aria-pressed={activeFolder === folder.id}
              className={cn(
                "max-w-[9rem] shrink-0 truncate rounded-full px-2.5 py-1 text-xs font-medium transition-colors",
                activeFolder === folder.id ? "bg-accent text-white" : "bg-tertiary text-secondary hover:text-main"
              )}
            >
              <span className="me-1">{folder.emoji}</span>
              {folder.name}
            </button>
          ))}
          <button
            type="button"
            onClick={() => {
              setFolderError(null);
              setFolderDialogOpen(true);
            }}
            className="shrink-0 rounded-full border border-dashed border-app p-1.5 text-secondary hover:bg-tertiary hover:text-main"
            aria-label={t(locale, "newFolder")}
            title={t(locale, "newFolder")}
          >
            <FolderPlus className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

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

        {isLoading && (
          <div className="space-y-2 px-2 py-2" aria-hidden="true">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="flex items-center gap-3 px-1 py-1.5">
                <div className="skeleton h-11 w-11 rounded-full" />
                <div className="flex-1 space-y-1.5">
                  <div className="skeleton h-3 w-2/3" />
                  <div className="skeleton h-2.5 w-1/2" />
                </div>
              </div>
            ))}
          </div>
        )}
        {!isLoading && chats.length === 0 && (
          <div className="px-3 py-6 text-sm text-secondary">
            {section === "calls" ? t(locale, "callsUnavailable") : section === "contacts" ? t(locale, "contacts") : t(locale, "noChats")}
          </div>
        )}
        {chats.map((chat) => (
          <ChatListItem
            key={chat.id}
            chat={chat}
            active={chat.id === activeChat}
            folders={folders}
            onClick={() => onOpenChat(chat.id)}
          />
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

      <Modal
        open={folderDialogOpen}
        onClose={() => {
          setFolderDialogOpen(false);
          setFolderError(null);
        }}
        label={t(locale, "newFolder")}
        panelClassName="max-w-sm p-4"
      >
        <h3 className="text-sm font-semibold text-main">{t(locale, "newFolder")}</h3>
        <form
          className="mt-3 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void submitFolder();
          }}
        >
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-secondary">{t(locale, "folderName")}</span>
            <input
              value={folderName}
              onChange={(e) => setFolderName(e.target.value)}
              maxLength={40}
              autoComplete="off"
              className="w-full rounded-xl border border-app bg-secondary px-3 py-2 text-sm text-main outline-none focus:border-accent focus:ring-2 focus:ring-accent/20"
            />
          </label>
          {folderError && (
            <p role="alert" className="rounded-lg bg-danger/10 px-3 py-1.5 text-xs text-danger">
              {folderError}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setFolderDialogOpen(false);
                setFolderError(null);
              }}
              className="rounded-lg px-3 py-1.5 text-xs text-secondary hover:bg-tertiary"
            >
              {t(locale, "cancel")}
            </button>
            <button
              type="submit"
              disabled={createFolder.isPending || !folderName.trim()}
              className="rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40"
            >
              {t(locale, "createFolder")}
            </button>
          </div>
        </form>
        {folders.length > 0 && (
          <div className="mt-4 border-t border-app pt-3">
            <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-secondary">{t(locale, "folders")}</p>
            <ul className="space-y-0.5">
              {folders.map((folder) => (
                <li key={folder.id} className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-secondary">
                  <span className="min-w-0 truncate text-main">
                    <span className="me-1">{folder.emoji}</span>
                    {folder.name}
                  </span>
                  <button
                    type="button"
                    disabled={deleteFolder.isPending}
                    onClick={() => void removeFolder(folder.id)}
                    className="rounded-md p-1 text-secondary hover:bg-tertiary hover:text-danger disabled:opacity-40"
                    aria-label={`${t(locale, "deleteFolder")} ${folder.name}`}
                    title={t(locale, "deleteFolder")}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Modal>
    </div>
  );
}

function ChatListItem({
  chat,
  active,
  folders,
  onClick,
}: {
  chat: ChatSummary;
  active: boolean;
  folders: ChatFolder[];
  onClick: () => void;
}) {
  const locale = useSessionStore((s) => s.locale);
  const queryClient = useQueryClient();
  const [menuOpen, setMenuOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [menuError, setMenuError] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const name = chat.title ?? chat.peer?.displayName ?? "Unknown";

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
        setMenuError(null);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenuOpen(false);
        setMenuError(null);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  async function update(patch: Record<string, unknown>) {
    if (busy) return;
    setBusy(true);
    setMenuError(null);
    try {
      await api.put(`/api/conversations/${chat.id}`, patch);
      await queryClient.invalidateQueries({ queryKey: ["conversations"] });
      queryClient.invalidateQueries({ queryKey: ["conversation", chat.id] });
      setMenuOpen(false);
    } catch (err) {
      setMenuError(err instanceof Error ? err.message : t(locale, "errorGeneric"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      ref={wrapRef}
      className="group relative mb-0.5"
      onContextMenu={(event) => {
        event.preventDefault();
        setMenuError(null);
        setMenuOpen(true);
      }}
    >
      <button
        type="button"
        onClick={onClick}
        className={cn(
          "flex w-full items-center gap-3 rounded-xl px-3 py-2.5 pe-9 text-start transition-colors",
          active ? "bg-accent text-white shadow-sm" : "hover:bg-tertiary"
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

      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          setMenuError(null);
          setMenuOpen((v) => !v);
        }}
        aria-label={t(locale, "chatActions")}
        title={t(locale, "chatActions")}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        className="absolute end-1.5 top-2 rounded-lg p-1.5 text-secondary opacity-100 transition-opacity hover:bg-tertiary hover:text-main focus-visible:opacity-100 md:opacity-0 md:group-hover:opacity-100"
      >
        <MoreHorizontal className="h-4 w-4" />
      </button>

      {menuOpen && (
        <div
          role="menu"
          aria-label={t(locale, "chatActions")}
          className="absolute end-2 top-11 z-30 w-52 rounded-xl border border-app bg-app p-1.5 shadow-xl"
        >
          <ChatMenuItem
            icon={Pin}
            label={chat.pinned ? t(locale, "unpin") : t(locale, "pin")}
            disabled={busy}
            onClick={() => void update({ pinned: !chat.pinned })}
          />
          <ChatMenuItem
            icon={chat.muted ? Volume2 : VolumeX}
            label={chat.muted ? t(locale, "unmute") : t(locale, "mute")}
            disabled={busy}
            onClick={() => void update({ muted: !chat.muted })}
          />
          <ChatMenuItem
            icon={Archive}
            label={chat.archived ? t(locale, "unarchive") : t(locale, "archive")}
            disabled={busy}
            onClick={() => void update({ archived: !chat.archived })}
          />
          <div className="my-1 border-t border-app" />
          <p className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-secondary">{t(locale, "moveToFolder")}</p>
          {chat.folderId && (
            <ChatMenuItem
              icon={Trash2}
              label={t(locale, "removeFromFolder")}
              disabled={busy}
              onClick={() => void update({ folderId: null })}
            />
          )}
          {folders.map((folder) => (
            <ChatMenuItem
              key={folder.id}
              icon={chat.folderId === folder.id ? Check : Folder}
              label={`${folder.emoji} ${folder.name}`}
              disabled={busy}
              onClick={() => void update({ folderId: folder.id })}
            />
          ))}
          {folders.length === 0 && (
            <p className="px-2 py-1 text-xs text-secondary">{t(locale, "newFolder")}</p>
          )}
          {menuError && (
            <p role="alert" className="px-2 py-1 text-xs text-danger">
              {menuError}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function ChatMenuItem({
  icon: Icon,
  label,
  onClick,
  disabled,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onClick}
      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-start text-xs text-main hover:bg-tertiary disabled:opacity-40"
    >
      <Icon className="h-3.5 w-3.5 shrink-0 text-secondary" />
      <span className="truncate">{label}</span>
    </button>
  );
}
