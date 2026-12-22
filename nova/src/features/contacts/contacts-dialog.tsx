"use client";

import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { X, UserPlus, UserMinus, Ban, MessageSquare, ShieldOff, Loader2 } from "lucide-react";
import { api } from "@/lib/api";
import { useSessionStore } from "@/stores/session-store";
import { t } from "@/lib/i18n";
import { initialsOf, avatarGradient, cn } from "@/lib/utils";
import { useUsersSearch } from "@/hooks/use-app-data";

interface ContactRow {
  id: string;
  alias: string | null;
  user: { id: string; username: string; displayName: string; avatarFileId: string | null; statusText: string };
}

interface ContactsResponse {
  contacts: ContactRow[];
  blocked: Array<{ id: string; username: string; displayName: string }>;
}

/** Contacts dialog: search people, add/remove contacts, block/unblock, start chats. */
export function ContactsDialog({
  open,
  onClose,
  onOpenChat,
}: {
  open: boolean;
  onClose: () => void;
  onOpenChat: (id: string) => void;
}) {
  const locale = useSessionStore((s) => s.locale);
  const meId = useSessionStore((s) => s.user?.id);
  const queryClient = useQueryClient();
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ["contacts"],
    queryFn: () => api.get<ContactsResponse>("/api/contacts"),
    enabled: open,
  });
  const { data: searchData } = useUsersSearch(open ? query : "");

  const contactIds = useMemo(() => new Set((data?.contacts ?? []).map((c) => c.user.id)), [data]);
  const blockedIds = useMemo(() => new Set((data?.blocked ?? []).map((b) => b.id)), [data]);
  const people = useMemo(() => (searchData?.users ?? []).filter((u) => u.id !== meId), [searchData, meId]);

  if (!open) return null;

  async function act(action: "add" | "remove" | "block" | "unblock", userId: string) {
    setBusy(true);
    setError(null);
    try {
      await api.post("/api/contacts", { action, userId });
      await queryClient.invalidateQueries({ queryKey: ["contacts"] });
    } catch (err) {
      setError(err instanceof Error ? err.message : t(locale, "errorGeneric"));
    } finally {
      setBusy(false);
    }
  }

  async function openPrivate(userId: string) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.post<{ conversationId: string }>("/api/conversations", {
        type: "PRIVATE",
        peerUserId: userId,
      });
      await queryClient.invalidateQueries({ queryKey: ["conversations"] });
      await queryClient.invalidateQueries({ queryKey: ["conversation", res.conversationId] });
      onOpenChat(res.conversationId);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t(locale, "errorGeneric"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={t(locale, "contacts")}
      onClick={onClose}
    >
      <div
        className="nova-scroll flex max-h-[85vh] w-full max-w-lg flex-col overflow-y-auto rounded-2xl border border-app bg-app p-5 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center gap-2">
          <UserPlus className="h-5 w-5 text-accent" />
          <h2 className="flex-1 text-base font-semibold text-main">{t(locale, "contacts")}</h2>
          <button type="button" onClick={onClose} aria-label={t(locale, "cancel")} className="rounded-lg p-1.5 text-secondary hover:bg-tertiary">
            <X className="h-5 w-5" />
          </button>
        </div>

        {error && (
          <p role="alert" className="mb-2 rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">
            {error}
          </p>
        )}

        {/* Add contact via search */}
        <div className="mb-3">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t(locale, "searchMessages")}
            aria-label={t(locale, "searchMessages")}
            className="w-full rounded-full bg-tertiary px-4 py-2 text-sm text-main outline-none focus:ring-2 focus:ring-accent/30"
          />
          {query.trim().length >= 2 && (
            <div className="mt-2 max-h-48 overflow-y-auto rounded-lg border border-app">
              {people.length === 0 && <p className="px-3 py-3 text-sm text-secondary">{t(locale, "noChats")}</p>}
              {people.map((u) => {
                const already = contactIds.has(u.id);
                const blocked = blockedIds.has(u.id);
                return (
                  <div key={u.id} className="flex items-center gap-2 px-3 py-2 hover:bg-secondary">
                    <div className={cn("flex h-8 w-8 items-center justify-center rounded-full bg-gradient-to-br text-xs font-semibold text-white", avatarGradient(u.id))}>
                      {initialsOf(u.displayName)}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm text-main">{u.displayName}</p>
                      <p className="truncate text-xs text-secondary">@{u.username}</p>
                    </div>
                    {blocked ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void act("unblock", u.id)}
                        className="rounded-lg bg-secondary px-2.5 py-1 text-xs text-main hover:bg-tertiary disabled:opacity-40"
                      >
                        {t(locale, "unblock")}
                      </button>
                    ) : already ? (
                      <span className="text-xs text-secondary">{t(locale, "savedOk")}</span>
                    ) : (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void act("add", u.id)}
                        className="flex items-center gap-1 rounded-lg bg-accent px-2.5 py-1 text-xs font-semibold text-white disabled:opacity-40"
                      >
                        <UserPlus className="h-3.5 w-3.5" /> {t(locale, "addContact")}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Contacts list */}
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-secondary">{t(locale, "contacts")}</h3>
          {isLoading && <Loader2 className="h-3.5 w-3.5 animate-spin text-secondary" />}
        </div>
        <div className="mb-4 space-y-1">
          {!isLoading && (data?.contacts.length ?? 0) === 0 && (
            <p className="rounded-lg bg-secondary px-3 py-3 text-sm text-secondary">{t(locale, "noChats")}</p>
          )}
          {(data?.contacts ?? []).map((c) => (
            <div key={c.id} className="flex items-center gap-2 rounded-lg border border-app px-3 py-2" data-testid="contact-row">
              <div className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br text-xs font-semibold text-white", avatarGradient(c.user.id))}>
                {initialsOf(c.user.displayName)}
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm text-main">{c.user.displayName}</p>
                <p className="truncate text-xs text-secondary">@{c.user.username}</p>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void openPrivate(c.user.id)}
                title={t(locale, "messageAction")}
                aria-label={`${t(locale, "messageAction")} ${c.user.displayName}`}
                className="rounded-lg p-1.5 text-accent hover:bg-tertiary disabled:opacity-40"
              >
                <MessageSquare className="h-4 w-4" />
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void act("block", c.user.id)}
                title={t(locale, "block")}
                aria-label={`${t(locale, "block")} ${c.user.displayName}`}
                className="rounded-lg p-1.5 text-secondary hover:bg-tertiary hover:text-danger disabled:opacity-40"
              >
                <Ban className="h-4 w-4" />
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void act("remove", c.user.id)}
                title={t(locale, "remove")}
                aria-label={`${t(locale, "remove")} ${c.user.displayName}`}
                className="rounded-lg p-1.5 text-secondary hover:bg-tertiary hover:text-danger disabled:opacity-40"
              >
                <UserMinus className="h-4 w-4" />
              </button>
            </div>
          ))}
        </div>

        {/* Blocked users */}
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-secondary">{t(locale, "blockedUsers")}</h3>
        <div className="space-y-1">
          {(data?.blocked ?? []).length === 0 && (
            <p className="rounded-lg bg-secondary px-3 py-2 text-sm text-secondary">—</p>
          )}
          {(data?.blocked ?? []).map((b) => (
            <div key={b.id} className="flex items-center gap-2 rounded-lg border border-app px-3 py-2" data-testid="blocked-row">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm text-main">{b.displayName}</p>
                <p className="truncate text-xs text-secondary">@{b.username}</p>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void act("unblock", b.id)}
                className="flex items-center gap-1 rounded-lg bg-secondary px-2.5 py-1 text-xs text-main hover:bg-tertiary disabled:opacity-40"
              >
                <ShieldOff className="h-3.5 w-3.5" /> {t(locale, "unblock")}
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
