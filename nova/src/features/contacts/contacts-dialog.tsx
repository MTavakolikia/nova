"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  X, UserPlus, UserMinus, Ban, MessageSquare, ShieldOff, Loader2, Search, MoreVertical,
  Pencil, UserRound, ExternalLink, AlertCircle, RefreshCw,
} from "lucide-react";
import { api, ApiClientError } from "@/lib/api";
import { useSessionStore } from "@/stores/session-store";
import { t } from "@/lib/i18n";
import { initialsOf, avatarGradient, cn } from "@/lib/utils";
import { useUsersSearch } from "@/hooks/use-app-data";
import { Modal } from "@/components/ui/modal";
import { Button, EmptyState, IconButton, SkeletonRows, toast } from "@/components/ui/primitives";

interface ContactRow {
  id: string;
  alias: string | null;
  firstName: string | null;
  lastName: string | null;
  createdAt?: string;
  user: {
    id: string;
    username: string;
    displayName: string;
    avatarFileId: string | null;
    statusText: string;
  };
}

interface ContactsResponse {
  contacts: ContactRow[];
  blocked: Array<{ id: string; username: string; displayName: string }>;
}

interface ContextMenuState {
  contact: ContactRow;
  x: number;
  y: number;
}

function displayNameOf(c: ContactRow): string {
  return c.alias?.trim() || c.user.displayName;
}

function letterOf(name: string): string {
  const ch = name.trim().charAt(0).toUpperCase();
  return /[A-Z]/.test(ch) ? ch : "#";
}

/**
 * Contacts experience: searchable grouped list, add-contact modal with
 * first/last name + username lookup, profile viewer, edit local names,
 * block/unblock, remove (with confirmation), and context menus. Renders as a
 * full-height dialog on desktop and a full-screen sheet on mobile.
 */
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
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);

  // Add contact modal
  const [addOpen, setAddOpen] = useState(false);
  const [addFirst, setAddFirst] = useState("");
  const [addLast, setAddLast] = useState("");
  const [addUsername, setAddUsername] = useState("");
  const [addBusy, setAddBusy] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [addFieldErrors, setAddFieldErrors] = useState<Record<string, string>>({});
  const [addSuccess, setAddSuccess] = useState<string | null>(null);

  // Profile viewer
  const [profile, setProfile] = useState<ContactRow | null>(null);

  // Edit local names
  const [editing, setEditing] = useState<ContactRow | null>(null);
  const [editFirst, setEditFirst] = useState("");
  const [editLast, setEditLast] = useState("");
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  // Destructive confirmation
  const [confirmRemove, setConfirmRemove] = useState<ContactRow | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const ctxRef = useRef<HTMLDivElement>(null);

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["contacts"],
    queryFn: () => api.get<ContactsResponse>("/api/contacts"),
    enabled: open,
  });
  const { data: searchData, isFetching: searching } = useUsersSearch(open ? query : "");

  const contactIds = useMemo(() => new Set((data?.contacts ?? []).map((c) => c.user.id)), [data]);
  const blockedIds = useMemo(() => new Set((data?.blocked ?? []).map((b) => b.id)), [data]);
  const people = useMemo(
    () => (searchData?.users ?? []).filter((u) => u.id !== meId && !contactIds.has(u.id) && !blockedIds.has(u.id)),
    [searchData, meId, contactIds, blockedIds]
  );

  // Reset transient state whenever the dialog closes.
  useEffect(() => {
    if (open) return;
    setQuery("");
    setError(null);
    setCtxMenu(null);
    setProfile(null);
    setEditing(null);
    setConfirmRemove(null);
    setAddOpen(false);
    setAddSuccess(null);
  }, [open]);

  useEffect(() => {
    if (!ctxMenu) return;
    const onDown = (event: MouseEvent) => {
      if (ctxRef.current && !ctxRef.current.contains(event.target as Node)) setCtxMenu(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setCtxMenu(null);
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [ctxMenu]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = data?.contacts ?? [];
    if (!q) return list;
    return list.filter((c) => {
      const hay = `${displayNameOf(c)} ${c.user.displayName} ${c.user.username} ${c.user.statusText ?? ""}`.toLowerCase();
      return hay.includes(q);
    });
  }, [data, query]);

  const grouped = useMemo(() => {
    const map = new Map<string, ContactRow[]>();
    for (const c of [...filtered].sort((a, b) => displayNameOf(a).localeCompare(displayNameOf(b)))) {
      const letter = letterOf(displayNameOf(c));
      const bucket = map.get(letter) ?? [];
      bucket.push(c);
      map.set(letter, bucket);
    }
    return [...map.entries()].sort(([a], [b]) => (a === "#" ? 1 : b === "#" ? -1 : a.localeCompare(b)));
  }, [filtered]);

  if (!open) return null;

  function messageFor(err: unknown): string {
    if (err instanceof ApiClientError) return err.message;
    return err instanceof Error ? err.message : t(locale, "errorGeneric");
  }

  async function refreshContacts() {
    await queryClient.invalidateQueries({ queryKey: ["contacts"] });
  }

  async function act(action: "add" | "remove" | "block" | "unblock", userId: string, reason?: string) {
    setBusyId(userId);
    setError(null);
    try {
      if (action === "add") {
        await api.post("/api/contacts", { action, userId });
      } else {
        await api.post("/api/contacts", { action, userId, ...(reason ? { reason } : {}) });
      }
      await refreshContacts();
      setCtxMenu(null);
      setProfile(null);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusyId(null);
    }
  }

  async function openPrivate(userId: string) {
    if (busyId) return;
    setBusyId(userId);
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
      setError(messageFor(err));
    } finally {
      setBusyId(null);
    }
  }

  function openAddModal(prefillUsername = "") {
    setAddFirst("");
    setAddLast("");
    setAddUsername(prefillUsername);
    setAddError(null);
    setAddFieldErrors({});
    setAddOpen(true);
  }

  async function submitAdd(event: React.FormEvent) {
    event.preventDefault();
    const first = addFirst.trim();
    const last = addLast.trim();
    const username = addUsername.trim().replace(/^@/, "").toLowerCase();
    const fieldErrors: Record<string, string> = {};
    if (!first) fieldErrors.firstName = "First name is required";
    else if (first.length > 60) fieldErrors.firstName = "First name is too long";
    if (last.length > 60) fieldErrors.lastName = "Last name is too long";
    if (!username) fieldErrors.username = "Username is required";
    else if (!/^[a-z0-9_]{3,32}$/.test(username)) fieldErrors.username = "Enter a valid username (letters, digits, underscores)";
    setAddFieldErrors(fieldErrors);
    if (Object.keys(fieldErrors).length > 0) return;
    setAddBusy(true);
    setAddError(null);
    try {
      await api.post("/api/contacts", { action: "add", username, firstName: first, lastName: last || undefined });
      await refreshContacts();
      setAddSuccess(`${first} was added to your contacts.`);
      setAddOpen(false);
      toast({ title: "Contact added", description: `${first} (@${username}) is now in your contacts.`, tone: "success" });
    } catch (err) {
      if (err instanceof ApiClientError && err.code === "already_contact") {
        setAddError("This person is already in your contacts.");
      } else if (err instanceof ApiClientError && (err.code === "not_found" || err.status === 404)) {
        setAddError("No Nova user was found with that username.");
      } else {
        setAddError(messageFor(err));
      }
    } finally {
      setAddBusy(false);
    }
  }

  function openEdit(contact: ContactRow) {
    setEditing(contact);
    setEditFirst(contact.firstName ?? contact.alias?.split(" ")[0] ?? "");
    setEditLast(contact.lastName ?? "");
    setEditError(null);
    setCtxMenu(null);
    setProfile(null);
  }

  async function submitEdit(event: React.FormEvent) {
    event.preventDefault();
    if (!editing) return;
    setEditBusy(true);
    setEditError(null);
    try {
      await api.post("/api/contacts", {
        action: "update",
        userId: editing.user.id,
        firstName: editFirst.trim() || undefined,
        lastName: editLast.trim() || undefined,
      });
      await refreshContacts();
      setEditing(null);
      toast({ title: "Contact updated", tone: "success" });
    } catch (err) {
      setEditError(messageFor(err));
    } finally {
      setEditBusy(false);
    }
  }

  async function submitRemove() {
    if (!confirmRemove) return;
    setConfirmBusy(true);
    setError(null);
    try {
      await api.post("/api/contacts", { action: "remove", userId: confirmRemove.user.id });
      await refreshContacts();
      setConfirmRemove(null);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setConfirmBusy(false);
    }
  }

  function openContextMenu(contact: ContactRow, x: number, y: number) {
    const width = 220;
    const height = 260;
    const clampedX = Math.max(8, Math.min(x, window.innerWidth - width - 8));
    const clampedY = Math.max(8, Math.min(y, window.innerHeight - height - 8));
    setCtxMenu({ contact, x: clampedX, y: clampedY });
  }

  const busy = busyId !== null;

  return (
    <>
      <Modal
        open={open}
        onClose={onClose}
        label={t(locale, "contacts")}
        panelClassName="flex h-[100dvh] max-h-[100dvh] w-full max-w-3xl flex-col overflow-hidden rounded-none p-0 md:h-[min(46rem,90dvh)] md:max-h-[90dvh] md:rounded-2xl"
      >
        {/* Header */}
        <div className="flex items-center gap-2 border-b border-app px-4 py-3 md:px-5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent/10 text-accent">
            <UserRound className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-base font-semibold text-main">{t(locale, "contacts")}</h2>
            <p className="truncate text-xs text-secondary">
              {(data?.contacts.length ?? 0)} saved · {(data?.blocked.length ?? 0)} blocked
            </p>
          </div>
          <Button
            variant="primary"
            size="sm"
            icon={<UserPlus className="h-4 w-4" aria-hidden="true" />}
            onClick={() => openAddModal()}
          >
            Add Contact
          </Button>
          <IconButton label={t(locale, "cancel")} variant="ghost" size="sm" onClick={onClose}>
            <X className="h-5 w-5" />
          </IconButton>
        </div>

        {/* Search */}
        <div className="border-b border-app px-4 py-3 md:px-5">
          <div className="relative">
            <Search className="pointer-events-none absolute inset-y-0 start-3 my-auto h-4 w-4 text-secondary" aria-hidden="true" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search contacts or find people by username"
              aria-label={t(locale, "searchMessages")}
              className="nova-input ps-9"
            />
            {searching && (
              <Loader2 className="absolute inset-y-0 end-3 my-auto h-4 w-4 animate-spin text-secondary" aria-hidden="true" />
            )}
          </div>
          {addSuccess && (
            <p role="status" className="mt-2 rounded-lg bg-emerald-500/10 px-3 py-1.5 text-xs text-emerald-600 dark:text-emerald-400">
              {addSuccess}
            </p>
          )}
          {error && (
            <div role="alert" className="mt-2 flex items-center gap-2 rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="min-w-0 flex-1">{error}</span>
              <button type="button" onClick={() => setError(null)} aria-label="Dismiss error" className="rounded p-0.5 hover:bg-danger/10">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>

        {/* Scrollable content */}
        <div className="nova-scroll flex-1 overflow-y-auto px-4 py-3 md:px-5">
          {isError && (
            <div role="alert" className="mb-3 flex items-center gap-3 rounded-xl border border-danger/30 bg-danger/5 px-3 py-2 text-sm text-danger">
              <span className="flex-1">Could not load contacts.</span>
              <Button size="sm" variant="secondary" icon={<RefreshCw className="h-3.5 w-3.5" />} onClick={() => void refetch()}>
                Retry
              </Button>
            </div>
          )}

          {/* People search results */}
          {query.trim().length >= 2 && people.length > 0 && (
            <section aria-label="People" className="mb-4">
              <h3 className="mb-1.5 px-1 text-[11px] font-semibold uppercase tracking-wide text-secondary">
                People on Nova
              </h3>
              <div className="space-y-1">
                {people.map((u) => (
                  <div key={u.id} className="nova-list-row border border-app">
                    <div className={cn("flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-br text-xs font-semibold text-white", avatarGradient(u.id))}>
                      {initialsOf(u.displayName)}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-main">{u.displayName}</p>
                      <p className="truncate text-xs text-secondary">@{u.username}</p>
                    </div>
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={busy}
                      onClick={() => {
                        void (async () => {
                          setBusyId(u.id);
                          setError(null);
                          try {
                            await api.post("/api/contacts", { action: "add", userId: u.id });
                            await refreshContacts();
                            toast({ title: "Contact added", description: u.displayName, tone: "success" });
                          } catch (err) {
                            setError(messageFor(err));
                          } finally {
                            setBusyId(null);
                          }
                        })();
                      }}
                    >
                      Add
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy}
                      onClick={() => void act("block", u.id)}
                    >
                      Block
                    </Button>
                  </div>
                ))}
              </div>
            </section>
          )}
          {query.trim().length >= 2 && !searching && people.length === 0 && (
            <div className="mb-3 flex items-center justify-between gap-2 rounded-xl border border-dashed border-app px-3 py-2 text-xs text-secondary">
              <span>No matching users found outside your contacts.</span>
              <button type="button" onClick={() => openAddModal(query.trim().replace(/^@/, ""))} className="font-medium text-accent hover:underline">
                Add by username
              </button>
            </div>
          )}

          {/* Contacts */}
          {isLoading ? (
            <SkeletonRows rows={5} />
          ) : filtered.length === 0 && data && data.contacts.length === 0 ? (
            <EmptyState
              icon={<UserPlus className="h-6 w-6" aria-hidden="true" />}
              title="No contacts yet"
              description="Add people by username to quickly start chats and see their status here."
              action={
                <Button size="sm" variant="primary" onClick={() => openAddModal()}>
                  Add your first contact
                </Button>
              }
            />
          ) : filtered.length === 0 ? (
            <EmptyState
              icon={<Search className="h-6 w-6" aria-hidden="true" />}
              title="No contacts match"
              description="Try a different name or username."
            />
          ) : (
            <div className="space-y-4">
              {grouped.map(([letter, rows]) => (
                <section key={letter} aria-label={`Contacts ${letter}`}>
                  <div className="sticky top-0 z-[1] mb-1 flex items-center gap-2 bg-app/95 px-1 py-1 backdrop-blur">
                    <span className="text-[11px] font-bold text-accent">{letter}</span>
                    <span className="h-px flex-1 bg-[var(--border)]" />
                    <span className="text-[10px] text-secondary">{rows.length}</span>
                  </div>
                  <div className="space-y-1">
                    {rows.map((c) => {
                      const name = displayNameOf(c);
                      const rowBusy = busyId === c.user.id;
                      return (
                        <div
                          key={c.id}
                          data-testid="contact-row"
                          onContextMenu={(event) => {
                            event.preventDefault();
                            openContextMenu(c, event.clientX, event.clientY);
                          }}
                          className="nova-list-row group relative border border-transparent hover:border-app"
                        >
                          <button
                            type="button"
                            onClick={() => setProfile(c)}
                            className="flex min-w-0 flex-1 items-center gap-3 text-start"
                            aria-label={`Open profile ${c.user.displayName}`}
                          >
                            {c.user.avatarFileId ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                src={`/api/files/${c.user.avatarFileId}?inline=1`}
                                alt=""
                                className="h-10 w-10 shrink-0 rounded-full object-cover"
                              />
                            ) : (
                              <span className={cn("flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-br text-xs font-semibold text-white", avatarGradient(c.user.id))}>
                                {initialsOf(name)}
                              </span>
                            )}
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-sm font-medium text-main">{name}</span>
                              <span className="block truncate text-xs text-secondary">
                                @{c.user.username}
                                {c.user.statusText ? <span className="text-secondary/80"> · {c.user.statusText}</span> : null}
                              </span>
                            </span>
                          </button>
                          <div className="flex shrink-0 items-center gap-0.5">
                            <IconButton
                              label={`${t(locale, "messageAction")} ${c.user.displayName}`}
                              tooltip={t(locale, "messageAction")}
                              size="sm"
                              variant="ghost"
                              disabled={busy}
                              onClick={() => void openPrivate(c.user.id)}
                              className="text-accent"
                            >
                              {rowBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <MessageSquare className="h-4 w-4" />}
                            </IconButton>
                            <IconButton
                              label={`${t(locale, "block")} ${c.user.displayName}`}
                              tooltip={t(locale, "block")}
                              size="sm"
                              variant="ghost"
                              disabled={busy}
                              onClick={() => void act("block", c.user.id)}
                              className="hover:text-danger"
                            >
                              <Ban className="h-4 w-4" />
                            </IconButton>
                            <IconButton
                              label={`${t(locale, "remove")} ${c.user.displayName}`}
                              tooltip={t(locale, "remove")}
                              size="sm"
                              variant="ghost"
                              disabled={busy}
                              onClick={() => void act("remove", c.user.id)}
                              className="hover:text-danger"
                            >
                              <UserMinus className="h-4 w-4" />
                            </IconButton>
                            <IconButton
                              label={`More actions for ${c.user.displayName}`}
                              tooltip="More actions"
                              size="sm"
                              variant="ghost"
                              aria-haspopup="menu"
                              onClick={(event) => {
                                const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
                                openContextMenu(c, rect.left, rect.bottom + 4);
                              }}
                            >
                              <MoreVertical className="h-4 w-4" />
                            </IconButton>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          )}

          {/* Blocked users */}
          <section className="mt-6 border-t border-app pt-4">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-secondary">
                {t(locale, "blockedUsers")}
              </h3>
              <span className="rounded-full bg-tertiary px-2 py-0.5 text-[10px] text-secondary">
                {data?.blocked.length ?? 0}
              </span>
            </div>
            {(data?.blocked ?? []).length === 0 ? (
              <p className="rounded-xl border border-dashed border-app px-3 py-3 text-xs text-secondary">
                You haven&apos;t blocked anyone. Blocked people can&apos;t message you or start new chats.
              </p>
            ) : (
              <div className="space-y-1">
                {(data?.blocked ?? []).map((b) => (
                  <div key={b.id} data-testid="blocked-row" className="nova-list-row border border-app">
                    <div className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br text-xs font-semibold text-white opacity-70", avatarGradient(b.id))}>
                      {initialsOf(b.displayName)}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm text-main">{b.displayName}</p>
                      <p className="truncate text-xs text-secondary">@{b.username}</p>
                    </div>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy}
                      icon={<ShieldOff className="h-3.5 w-3.5" aria-hidden="true" />}
                      onClick={() => void act("unblock", b.id)}
                    >
                      {t(locale, "unblock")}
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </Modal>

      {/* Context menu */}
      {ctxMenu && (
        <div
          ref={ctxRef}
          role="menu"
          aria-label={`Actions for ${displayNameOf(ctxMenu.contact)}`}
          className="nova-menu-panel motion-popover-panel fixed z-[90]"
          style={{ left: ctxMenu.x, top: ctxMenu.y, width: 220 }}
        >
          <button
            type="button"
            role="menuitem"
            className="nova-menu-item"
            onClick={() => {
              const c = ctxMenu.contact;
              setCtxMenu(null);
              void openPrivate(c.user.id);
            }}
          >
            <MessageSquare className="h-4 w-4" aria-hidden="true" /> Message
          </button>
          <button
            type="button"
            role="menuitem"
            className="nova-menu-item"
            onClick={() => {
              setProfile(ctxMenu.contact);
              setCtxMenu(null);
            }}
          >
            <ExternalLink className="h-4 w-4" aria-hidden="true" /> View profile
          </button>
          <button
            type="button"
            role="menuitem"
            className="nova-menu-item"
            onClick={() => openEdit(ctxMenu.contact)}
          >
            <Pencil className="h-4 w-4" aria-hidden="true" /> Edit contact name
          </button>
          <button
            type="button"
            role="menuitem"
            className="nova-menu-item"
            onClick={() => {
              const c = ctxMenu.contact;
              setCtxMenu(null);
              void act("block", c.user.id);
            }}
          >
            <Ban className="h-4 w-4" aria-hidden="true" /> {t(locale, "block")}
          </button>
          <button
            type="button"
            role="menuitem"
            className="nova-menu-item text-danger"
            data-danger="true"
            onClick={() => {
              setConfirmRemove(ctxMenu.contact);
              setCtxMenu(null);
            }}
          >
            <UserMinus className="h-4 w-4" aria-hidden="true" /> {t(locale, "remove")}
          </button>
        </div>
      )}

      {/* Add Contact modal */}
      <Modal
        open={addOpen}
        onClose={() => !addBusy && setAddOpen(false)}
        label="Add contact"
        panelClassName="max-w-md p-5"
        dismissible={!addBusy}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-main">Add contact</h2>
            <p className="mt-0.5 text-xs text-secondary">Find someone on Nova by their username.</p>
          </div>
          <IconButton label="Close" size="sm" onClick={() => setAddOpen(false)} disabled={addBusy}>
            <X className="h-4 w-4" />
          </IconButton>
        </div>
        <form className="mt-4 space-y-3" onSubmit={(e) => void submitAdd(e)} noValidate>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="contact-first" className="mb-1 block text-xs font-medium text-secondary">
                First name <span className="text-danger">*</span>
              </label>
              <input
                id="contact-first"
                value={addFirst}
                onChange={(e) => setAddFirst(e.target.value)}
                className="nova-input"
                aria-invalid={Boolean(addFieldErrors.firstName)}
                aria-describedby={addFieldErrors.firstName ? "contact-first-error" : undefined}
                autoComplete="off"
                data-autofocus
              />
              {addFieldErrors.firstName && (
                <p id="contact-first-error" className="mt-1 text-xs text-danger">{addFieldErrors.firstName}</p>
              )}
            </div>
            <div>
              <label htmlFor="contact-last" className="mb-1 block text-xs font-medium text-secondary">
                Last name <span className="text-secondary">(optional)</span>
              </label>
              <input
                id="contact-last"
                value={addLast}
                onChange={(e) => setAddLast(e.target.value)}
                className="nova-input"
                aria-invalid={Boolean(addFieldErrors.lastName)}
                autoComplete="off"
              />
              {addFieldErrors.lastName && <p className="mt-1 text-xs text-danger">{addFieldErrors.lastName}</p>}
            </div>
          </div>
          <div>
            <label htmlFor="contact-username" className="mb-1 block text-xs font-medium text-secondary">
              Username <span className="text-danger">*</span>
            </label>
            <div className="relative">
              <span className="pointer-events-none absolute inset-y-0 start-3 flex items-center text-sm text-secondary">@</span>
              <input
                id="contact-username"
                value={addUsername}
                onChange={(e) => {
                  setAddUsername(e.target.value);
                  setAddError(null);
                }}
                className="nova-input ps-7"
                placeholder="username"
                aria-invalid={Boolean(addFieldErrors.username)}
                aria-describedby={addFieldErrors.username ? "contact-username-error" : "contact-username-hint"}
                autoCapitalize="none"
                autoComplete="off"
              />
            </div>
            {addFieldErrors.username ? (
              <p id="contact-username-error" className="mt-1 text-xs text-danger">{addFieldErrors.username}</p>
            ) : (
              <p id="contact-username-hint" className="mt-1 text-[11px] text-secondary">
                Usernames are letters, numbers and underscores. Phone-number lookup isn&apos;t supported in this deployment.
              </p>
            )}
          </div>
          {addError && (
            <p role="alert" className="rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger">
              {addError}
            </p>
          )}
          {addUsername.trim().replace(/^@/, "").length >= 2 && (
            <div className="rounded-xl border border-app bg-secondary p-2">
              <p className="mb-1 px-1 text-[10px] font-semibold uppercase tracking-wide text-secondary">Lookup</p>
              {searchData?.users?.filter((u) => u.id !== meId).slice(0, 3).map((u) => (
                <button
                  key={u.id}
                  type="button"
                  onClick={() => {
                    setAddUsername(u.username);
                    if (!addFirst) setAddFirst(u.displayName.split(" ")[0] ?? "");
                    if (!addLast && u.displayName.includes(" ")) setAddLast(u.displayName.split(" ").slice(1).join(" "));
                  }}
                  className="nova-list-row py-1.5 text-start"
                >
                  <span className={cn("flex h-8 w-8 items-center justify-center rounded-full bg-gradient-to-br text-[10px] font-semibold text-white", avatarGradient(u.id))}>
                    {initialsOf(u.displayName)}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-medium text-main">{u.displayName}</span>
                    <span className="block truncate text-[11px] text-secondary">@{u.username}</span>
                  </span>
                  {contactIds.has(u.id) && <span className="text-[10px] text-secondary">Already saved</span>}
                </button>
              ))}
            </div>
          )}
          <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">
            <Button variant="secondary" onClick={() => setAddOpen(false)} disabled={addBusy}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={addBusy} disabled={addBusy}>
              Add contact
            </Button>
          </div>
        </form>
      </Modal>

      {/* Profile modal */}
      <Modal
        open={profile !== null}
        onClose={() => setProfile(null)}
        label={profile ? `Profile: ${displayNameOf(profile)}` : "Profile"}
        panelClassName="max-w-sm p-5"
      >
        {profile && (
          <div className="text-center">
            <div className="mx-auto mb-3 flex h-20 w-20 items-center justify-center overflow-hidden rounded-full bg-gradient-to-br from-indigo-500 to-violet-600 text-2xl font-semibold text-white">
              {profile.user.avatarFileId ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={`/api/files/${profile.user.avatarFileId}?inline=1`} alt="" className="h-full w-full object-cover" />
              ) : (
                initialsOf(displayNameOf(profile))
              )}
            </div>
            <h2 className="text-lg font-semibold text-main">{displayNameOf(profile)}</h2>
            <p className="text-sm text-secondary">@{profile.user.username}</p>
            {profile.alias && profile.alias !== profile.user.displayName && (
              <p className="mt-1 text-xs text-secondary">Nova name: {profile.user.displayName}</p>
            )}
            {profile.user.statusText && (
              <p className="mt-3 rounded-xl bg-secondary px-3 py-2 text-sm text-main">{profile.user.statusText}</p>
            )}
            <div className="mt-5 grid grid-cols-2 gap-2">
              <Button variant="primary" icon={<MessageSquare className="h-4 w-4" />} onClick={() => void openPrivate(profile.user.id)} disabled={busy}>
                Message
              </Button>
              <Button variant="secondary" icon={<Pencil className="h-4 w-4" />} onClick={() => openEdit(profile)}>
                Edit name
              </Button>
              <Button variant="secondary" icon={<Ban className="h-4 w-4" />} onClick={() => void act("block", profile.user.id)} disabled={busy}>
                {t(locale, "block")}
              </Button>
              <Button variant="danger" icon={<UserMinus className="h-4 w-4" />} onClick={() => setConfirmRemove(profile)} disabled={busy}>
                {t(locale, "remove")}
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Edit local names modal */}
      <Modal
        open={editing !== null}
        onClose={() => !editBusy && setEditing(null)}
        label="Edit contact"
        panelClassName="max-w-sm p-5"
        dismissible={!editBusy}
      >
        {editing && (
          <form onSubmit={(e) => void submitEdit(e)} className="space-y-3">
            <h2 className="text-base font-semibold text-main">Edit contact name</h2>
            <p className="text-xs text-secondary">Saved locally for your account only; @{editing.user.username} is unchanged.</p>
            <div>
              <label htmlFor="edit-first" className="mb-1 block text-xs font-medium text-secondary">First name</label>
              <input id="edit-first" value={editFirst} onChange={(e) => setEditFirst(e.target.value)} className="nova-input" maxLength={60} data-autofocus />
            </div>
            <div>
              <label htmlFor="edit-last" className="mb-1 block text-xs font-medium text-secondary">Last name</label>
              <input id="edit-last" value={editLast} onChange={(e) => setEditLast(e.target.value)} className="nova-input" maxLength={60} />
            </div>
            {editError && <p role="alert" className="rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger">{editError}</p>}
            <div className="flex justify-end gap-2 pt-1">
              <Button variant="secondary" onClick={() => setEditing(null)} disabled={editBusy}>Cancel</Button>
              <Button type="submit" variant="primary" loading={editBusy} disabled={editBusy}>Save changes</Button>
            </div>
          </form>
        )}
      </Modal>

      {/* Remove confirmation */}
      <Modal
        open={confirmRemove !== null}
        onClose={() => !confirmBusy && setConfirmRemove(null)}
        label="Remove contact"
        panelClassName="max-w-sm p-5"
        dismissible={!confirmBusy}
      >
        {confirmRemove && (
          <>
            <h2 className="text-base font-semibold text-main">Remove contact?</h2>
            <p className="mt-2 text-sm text-secondary">
              {displayNameOf(confirmRemove)} (@{confirmRemove.user.username}) will be removed from your contacts. Existing chats are kept.
            </p>
            <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button variant="secondary" onClick={() => setConfirmRemove(null)} disabled={confirmBusy}>Cancel</Button>
              <Button variant="danger" loading={confirmBusy} disabled={confirmBusy} onClick={() => void submitRemove()}>
                Remove
              </Button>
            </div>
          </>
        )}
      </Modal>
    </>
  );
}
