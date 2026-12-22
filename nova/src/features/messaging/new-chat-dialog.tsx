"use client";

import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Users, Radio, UserPlus } from "lucide-react";
import { api } from "@/lib/api";
import { useUsersSearch } from "@/hooks/use-app-data";
import { useSessionStore } from "@/stores/session-store";
import { t } from "@/lib/i18n";
import { initialsOf, avatarGradient, cn } from "@/lib/utils";

type DialogKind = "chat" | "group" | "channel";

/** New private chat / group / channel creation dialog. */
export function NewChatDialog({
  kind,
  onClose,
  onOpenChat,
}: {
  kind: DialogKind | null;
  onClose: () => void;
  onOpenChat: (id: string) => void;
}) {
  const locale = useSessionStore((s) => s.locale);
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<DialogKind>("chat");
  const [query, setQuery] = useState("");
  const [title, setTitle] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const { data } = useUsersSearch(query);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (kind !== null) setMode(kind);
  }, [kind]);

  useEffect(() => {
    if (kind === null) {
      setQuery("");
      setTitle("");
      setSelected([]);
      setError(null);
    }
  }, [kind]);

  const users = useMemo(() => data?.users ?? [], [data]);

  if (kind === null) return null;

  async function startPrivate(userId: string) {
    setPending(true);
    setError(null);
    try {
      const res = await api.post<{ conversationId: string }>("/api/conversations", {
        type: "PRIVATE",
        peerUserId: userId,
      });
      await queryClient.invalidateQueries({ queryKey: ["conversations"] });
      onOpenChat(res.conversationId);
    } catch (err) {
      setError(err instanceof Error ? err.message : t(locale, "errorGeneric"));
    } finally {
      setPending(false);
    }
  }

  async function createGroup(type: "GROUP" | "CHANNEL") {
    if (!title.trim()) {
      setError("A title is required");
      return;
    }
    setPending(true);
    setError(null);
    try {
      const res = await api.post<{ conversationId: string }>("/api/conversations", {
        type,
        title: title.trim(),
        memberIds: selected,
      });
      await queryClient.invalidateQueries({ queryKey: ["conversations"] });
      onOpenChat(res.conversationId);
    } catch (err) {
      setError(err instanceof Error ? err.message : t(locale, "errorGeneric"));
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" onClick={onClose}>
      <div
        className="w-full max-w-md rounded-2xl bg-app p-5 shadow-xl border border-app"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center gap-2">
          {mode === "group" && <Users className="h-5 w-5 text-accent" />}
          {mode === "channel" && <Radio className="h-5 w-5 text-accent" />}
          {mode === "chat" && <UserPlus className="h-5 w-5 text-accent" />}
          <h3 className="text-base font-semibold text-main">
            {mode === "chat" ? t(locale, "newConversation") : mode === "group" ? t(locale, "newGroup") : t(locale, "newChannel")}
          </h3>
        </div>

        <div className="mb-3 flex gap-2">
          {(["chat", "group", "channel"] as DialogKind[]).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setMode(k)}
              className={cn("flex-1 rounded-lg px-3 py-1.5 text-sm", mode === k ? "bg-accent text-white" : "bg-secondary text-main")}
            >
              {k === "chat" ? t(locale, "newConversation") : k === "group" ? t(locale, "newGroup") : t(locale, "newChannel")}
            </button>
          ))}
        </div>

        {mode !== "chat" && (
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={mode === "group" ? t(locale, "newGroup") : t(locale, "newChannel")}
            className="mb-3 w-full rounded-lg border border-app bg-secondary px-3 py-2 text-sm text-main outline-none focus:border-accent"
          />
        )}

        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t(locale, "search")}
          className="mb-2 w-full rounded-full bg-tertiary px-4 py-2 text-sm text-main outline-none focus:ring-2 focus:ring-accent/30"
        />
        {error && <p className="mb-2 text-sm text-danger">{error}</p>}

        <div className="nova-scroll max-h-64 overflow-y-auto rounded-lg border border-app">
          {users.length === 0 && <p className="px-3 py-4 text-sm text-secondary">{query.length < 2 ? "Type at least 2 characters" : "No users found"}</p>}
          {users.map((u) => {
            const isSelected = selected.includes(u.id);
            const rowInteractive = mode === "chat";
            return (
              <div
                key={u.id}
                className={cn(
                  "flex items-center gap-3 px-3 py-2",
                  rowInteractive ? "cursor-pointer hover:bg-secondary" : "hover:bg-secondary"
                )}
                role={rowInteractive ? "button" : undefined}
                tabIndex={rowInteractive ? 0 : undefined}
                onKeyDown={(e) => {
                  if (rowInteractive && e.key === "Enter" && !pending) startPrivate(u.id);
                }}
                onClick={() => rowInteractive && !pending && startPrivate(u.id)}
              >
                <input
                  type="checkbox"
                  checked={isSelected}
                  disabled={rowInteractive}
                  onChange={(e) => {
                    setSelected((prev) => (e.target.checked ? [...prev, u.id] : prev.filter((id) => id !== u.id)));
                  }}
                  onClick={(e) => e.stopPropagation()}
                  className="h-4 w-4 accent-[var(--accent)]"
                />
                <div className={cn("flex h-8 w-8 items-center justify-center rounded-full bg-gradient-to-br text-xs font-semibold text-white", avatarGradient(u.id))}>
                  {initialsOf(u.displayName)}
                </div>
                <div className="min-w-0">
                  <p className="truncate text-sm text-main">{u.displayName}</p>
                  <p className="text-xs text-secondary">@{u.username}</p>
                </div>
              </div>
            );
          })}
        </div>

        <div className="mt-3 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-lg px-3 py-2 text-sm text-secondary hover:bg-secondary">
            {t(locale, "cancel")}
          </button>
          {mode !== "chat" && (
            <button
              type="button"
              disabled={pending || !title.trim()}
              onClick={() => createGroup(mode === "group" ? "GROUP" : "CHANNEL")}
              className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
            >
              {t(locale, "create")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
