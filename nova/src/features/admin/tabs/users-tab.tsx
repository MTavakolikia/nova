"use client";

import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { UserPlus, RefreshCw, MessageSquare } from "lucide-react";
import { initialsOf, avatarGradient, cn } from "@/lib/utils";
import { AdminMessageModal } from "../admin-message-modal";
import { api } from "@/lib/api";
import { useSessionStore } from "@/stores/session-store";
import { useAdminQuery, useDebouncedValue, errorMessage } from "../hooks";
import {
  Badge,
  ConfirmDialog,
  ErrorBanner,
  Feedback,
  Loading,
  Modal,
  Pagination,
  Panel,
  TableWrap,
  Td,
  Th,
  dangerButtonClass,
  inputClass,
  primaryButtonClass,
  secondaryButtonClass,
  selectClass,
  textareaClass,
  formatDateTime,
} from "../shared";
import type { AdminRole, AdminUser } from "../types";

interface UsersResponse {
  users: AdminUser[];
  total: number;
  page: number;
  limit: number;
  pages: number;
}

type Dialog =
  | { kind: "create" }
  | { kind: "message"; user: AdminUser }
  | { kind: "edit"; user: AdminUser }
  | { kind: "password"; user: AdminUser }
  | { kind: "suspend"; user: AdminUser }
  | { kind: "confirm"; title: string; message: string; confirmLabel: string; danger?: boolean; run: () => Promise<void> };

export function UsersTab() {
  const queryClient = useQueryClient();
  const selfId = useSessionStore((s) => s.user?.id);
  const [q, setQ] = useState("");
  const [role, setRole] = useState<"" | AdminRole>("");
  const [status, setStatus] = useState<"all" | "active" | "suspended" | "deleted">("all");
  const [sort, setSort] = useState<"createdAt" | "displayName" | "username" | "lastActiveAt">("createdAt");
  const [order, setOrder] = useState<"asc" | "desc">("desc");
  const [page, setPage] = useState(1);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const debouncedQ = useDebouncedValue(q);

  const query = useMemo(() => {
    const params = new URLSearchParams();
    params.set("page", String(page));
    params.set("limit", "25");
    params.set("status", status);
    if (debouncedQ.trim()) params.set("q", debouncedQ.trim());
    if (role) params.set("role", role);
    params.set("sort", sort);
    params.set("order", order);
    return params.toString();
  }, [page, status, role, debouncedQ, sort, order]);

  const { data, isLoading, error: queryError, isFetching, refetch } = useAdminQuery<UsersResponse>(
    ["admin", "users", query],
    `/api/admin/users?${query}`
  );

  function invalidate() {
    setError(null);
    void queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
    void queryClient.invalidateQueries({ queryKey: ["admin", "overview"] });
  }

  function notify(message: string) {
    setFeedback(message);
    setError(null);
    invalidate();
  }

  async function runAction(run: () => Promise<void>, message: string) {
    setError(null);
    try {
      await run();
      notify(message);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setDialog(null);
    }
  }

  const users = data?.users ?? [];

  return (
    <div className="space-y-4">
      <Panel
        title="Users"
        description="Search, verify and manage accounts. Role changes take effect immediately."
        actions={
          <>
            <button
              type="button"
              className={secondaryButtonClass}
              onClick={() => void refetch()}
              disabled={isFetching}
              aria-label="Refresh users"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} /> Refresh
            </button>
            <button type="button" className={primaryButtonClass} onClick={() => setDialog({ kind: "create" })}>
              <UserPlus className="h-4 w-4" /> New user
            </button>
          </>
        }
      >
        <Feedback message={feedback} />
        <ErrorBanner message={error ?? (queryError ? errorMessage(queryError) : null)} />

        <div className="mb-3 flex flex-wrap gap-2">
          <input
            type="search"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(1);
            }}
            placeholder="Search name, username or email…"
            aria-label="Search users"
            className={`${inputClass} max-w-xs flex-1`}
          />
          <select
            value={role}
            onChange={(e) => {
              setRole(e.target.value as "" | AdminRole);
              setPage(1);
            }}
            aria-label="Filter by role"
            className={selectClass}
          >
            <option value="">All roles</option>
            <option value="USER">User</option>
            <option value="SUPER_ADMIN">Super admin</option>
          </select>
          <select
            value={status}
            onChange={(e) => {
              setStatus(e.target.value as typeof status);
              setPage(1);
            }}
            aria-label="Filter by status"
            className={selectClass}
          >
            <option value="all">All statuses</option>
            <option value="active">Active</option>
            <option value="suspended">Suspended</option>
            <option value="deleted">Deleted</option>
          </select>
          <select
            value={`${sort}:${order}`}
            onChange={(e) => {
              const [nextSort, nextOrder] = e.target.value.split(":") as [
                "createdAt" | "displayName" | "username" | "lastActiveAt",
                "asc" | "desc",
              ];
              setSort(nextSort);
              setOrder(nextOrder);
              setPage(1);
            }}
            aria-label="Sort users"
            className={selectClass}
          >
            <option value="createdAt:desc">Newest first</option>
            <option value="createdAt:asc">Oldest first</option>
            <option value="displayName:asc">Name A–Z</option>
            <option value="displayName:desc">Name Z–A</option>
            <option value="username:asc">Username A–Z</option>
            <option value="username:desc">Username Z–A</option>
            <option value="lastActiveAt:desc">Recently active</option>
            <option value="lastActiveAt:asc">Least recently active</option>
          </select>
        </div>

        {isLoading ? (
          <Loading label="Loading users…" />
        ) : users.length === 0 ? (
          <p className="py-8 text-center text-sm text-secondary">No users match these filters.</p>
        ) : (
          <>
            <TableWrap>
              <thead>
                <tr>
                  <Th>User</Th>
                  <Th>Role</Th>
                  <Th>Status</Th>
                  <Th>Sessions</Th>
                  <Th>Joined</Th>
                  <Th className="text-end">Actions</Th>
                </tr>
              </thead>
              <tbody>
                {users.map((u) => {
                  const isSelf = u.id === selfId;
                  return (
                    <tr key={u.id}>
                      <Td>
                        <div className="flex min-w-[220px] items-center gap-2.5">
                          <div
                            className={cn(
                              "flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full bg-gradient-to-br text-[11px] font-semibold text-white",
                              avatarGradient(u.id)
                            )}
                          >
                            {u.avatarFileId ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img src={`/api/files/${u.avatarFileId}?inline=1`} alt="" className="h-full w-full object-cover" />
                            ) : (
                              initialsOf(u.displayName)
                            )}
                          </div>
                          <div className="min-w-0">
                            <p className="truncate font-medium text-main">
                              {u.displayName}
                              {isSelf && <span className="ms-1 text-[11px] text-secondary">(you)</span>}
                            </p>
                            <p className="truncate text-xs text-secondary">@{u.username}</p>
                            <p className="truncate text-xs text-secondary">{u.email}</p>
                            {u.statusText && <p className="truncate text-[11px] text-secondary">“{u.statusText}”</p>}
                          </div>
                        </div>
                      </Td>
                      <Td>
                        <div className="flex flex-col gap-1">
                          <Badge tone={u.role === "SUPER_ADMIN" ? "accent" : "neutral"}>
                            {u.role === "SUPER_ADMIN" ? "Super admin" : "User"}
                          </Badge>
                          {u.emailVerified ? (
                            <span className="text-[11px] text-emerald-600 dark:text-emerald-400">Email verified</span>
                          ) : (
                            <span className="text-[11px] text-secondary">Email unverified</span>
                          )}
                        </div>
                      </Td>
                      <Td>
                        {u.deletedAt ? (
                          <div>
                            <Badge tone="danger">Deleted</Badge>
                            <p className="mt-1 text-[11px] text-secondary">{formatDateTime(u.deletedAt)}</p>
                          </div>
                        ) : u.suspendedAt ? (
                          <div>
                            <Badge tone="warning">Suspended</Badge>
                            <p className="mt-1 max-w-[200px] text-[11px] text-secondary">
                              {u.suspendedReason || "No reason recorded"}
                            </p>
                          </div>
                        ) : (
                          <Badge tone="success">Active</Badge>
                        )}
                      </Td>
                      <Td>
                        <p className="text-sm">{u.activeSessions ?? 0} active</p>
                        <p className="text-[11px] text-secondary">
                          Last {formatDateTime(u.lastActiveAt) === "—" ? "never" : formatDateTime(u.lastActiveAt)}
                        </p>
                      </Td>
                      <Td className="whitespace-nowrap text-xs text-secondary">{formatDateTime(u.createdAt)}</Td>
                      <Td>
                        <div className="flex min-w-[220px] flex-wrap justify-end gap-1.5">
                          {u.deletedAt ? (
                            <button
                              type="button"
                              className={secondaryButtonClass}
                              onClick={() =>
                                setDialog({
                                  kind: "confirm",
                                  title: "Restore user",
                                  message: `Restore ${u.displayName} (@${u.username}) and allow them to sign in again?`,
                                  confirmLabel: "Restore",
                                  run: async () => {
                                    await api.post(`/api/admin/users/${u.id}/restore`);
                                    notify("User restored");
                                  },
                                })
                              }
                            >
                              Restore
                            </button>
                          ) : (
                            <>
                              {!isSelf && (
                                <button
                                  type="button"
                                  className={primaryButtonClass}
                                  onClick={() => setDialog({ kind: "message", user: u })}
                                >
                                  <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" /> Send message
                                </button>
                              )}
                              <button
                                type="button"
                                className={secondaryButtonClass}
                                onClick={() => setDialog({ kind: "edit", user: u })}
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                className={secondaryButtonClass}
                                onClick={() => setDialog({ kind: "password", user: u })}
                              >
                                Password
                              </button>
                              {u.suspendedAt ? (
                                <button
                                  type="button"
                                  className={secondaryButtonClass}
                                  onClick={() =>
                                    setDialog({
                                      kind: "confirm",
                                      title: "Unsuspend user",
                                      message: `Restore access for ${u.displayName}? They will be able to sign in immediately.`,
                                      confirmLabel: "Unsuspend",
                                      run: async () => {
                                        await api.patch(`/api/admin/users/${u.id}`, { suspended: false });
                                        notify("User unsuspended");
                                      },
                                    })
                                  }
                                >
                                  Unsuspend
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  className={dangerButtonClass}
                                  disabled={isSelf}
                                  onClick={() => setDialog({ kind: "suspend", user: u })}
                                >
                                  Suspend
                                </button>
                              )}
                              <button
                                type="button"
                                className={secondaryButtonClass}
                                onClick={() =>
                                  setDialog({
                                    kind: "confirm",
                                    title: "Revoke sessions",
                                    message: `Sign ${u.displayName} out of all devices?`,
                                    confirmLabel: "Revoke sessions",
                                    danger: true,
                                    run: async () => {
                                      const res = await api.post<{ revoked: number }>(
                                        `/api/admin/users/${u.id}/revoke-sessions`
                                      );
                                      notify(`${res.revoked} session(s) revoked`);
                                    },
                                  })
                                }
                              >
                                Sessions
                              </button>
                              {!isSelf && (
                                <button
                                  type="button"
                                  className={dangerButtonClass}
                                  onClick={() =>
                                    setDialog({
                                      kind: "confirm",
                                      title: "Delete user",
                                      message: `Soft-delete ${u.displayName} (@${u.username})? Their sessions are revoked and their profile is hidden. This can be undone.`,
                                      confirmLabel: "Delete user",
                                      danger: true,
                                      run: async () => {
                                        await api.delete(`/api/admin/users/${u.id}`);
                                        notify("User deleted");
                                      },
                                    })
                                  }
                                >
                                  Delete
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      </Td>
                    </tr>
                  );
                })}
              </tbody>
            </TableWrap>
            <Pagination page={data?.page ?? 1} pages={data?.pages ?? 1} total={data?.total ?? 0} onPage={setPage} />
          </>
        )}
      </Panel>

      {dialog?.kind === "create" && (
        <UserFormModal mode="create" onClose={() => setDialog(null)} onDone={notify} />
      )}
      {dialog?.kind === "message" && (
        <AdminMessageModal
          user={dialog.user}
          onClose={() => setDialog(null)}
          onDone={(message) => {
            setFeedback(message);
            setError(null);
            void queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
          }}
        />
      )}
      {dialog?.kind === "edit" && (
        <UserFormModal mode="edit" user={dialog.user} onClose={() => setDialog(null)} onDone={notify} />
      )}
      {dialog?.kind === "password" && (
        <PasswordModal
          user={dialog.user}
          onClose={() => setDialog(null)}
          onDone={(revoked) => notify(`Password updated${revoked ? `, ${revoked} session(s) revoked` : ""}`)}
        />
      )}
      {dialog?.kind === "suspend" && (
        <SuspendModal
          user={dialog.user}
          onClose={() => setDialog(null)}
          onDone={(revoked) => notify(`User suspended${revoked ? `, ${revoked} session(s) revoked` : ""}`)}
        />
      )}
      {dialog?.kind === "confirm" && (
        <ConfirmDialog
          title={dialog.title}
          message={dialog.message}
          confirmLabel={dialog.confirmLabel}
          danger={dialog.danger}
          onClose={() => setDialog(null)}
          onConfirm={() => runAction(dialog.run, `${dialog.confirmLabel} completed`)}
        />
      )}
    </div>
  );
}

function UserFormModal({
  mode,
  user,
  onClose,
  onDone,
}: {
  mode: "create" | "edit";
  user?: AdminUser;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const queryClient = useQueryClient();
  const [email, setEmail] = useState(user?.email ?? "");
  const [username, setUsername] = useState(user?.username ?? "");
  const [displayName, setDisplayName] = useState(user?.displayName ?? "");
  const [bio, setBio] = useState(user?.bio ?? "");
  const [statusText, setStatusText] = useState(user?.statusText ?? "");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<AdminRole>(user?.role ?? "USER");
  const [emailVerified, setEmailVerified] = useState(Boolean(user?.emailVerified ?? true));
  const [error, setError] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: async () => {
      if (mode === "create") {
        return api.post("/api/admin/users", {
          email,
          username,
          displayName,
          password,
          role,
          emailVerified,
        });
      }
      return api.patch(`/api/admin/users/${user!.id}`, {
        email,
        username,
        displayName,
        bio,
        statusText,
        role,
        emailVerified,
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "overview"] });
      onDone(mode === "create" ? "User created" : "User updated");
      onClose();
    },
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <Modal
      title={mode === "create" ? "Create user" : `Edit ${user?.displayName}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className={secondaryButtonClass} onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            form="admin-user-form"
            className={primaryButtonClass}
            disabled={mutation.isPending}
          >
            {mutation.isPending ? "Saving…" : mode === "create" ? "Create user" : "Save changes"}
          </button>
        </>
      }
    >
      <ErrorBanner message={error} />
      <form
        id="admin-user-form"
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          mutation.mutate();
        }}
      >
        <div>
          <label htmlFor="admin-user-display-name" className="mb-1 block text-xs font-medium text-secondary">
            Display name
          </label>
          <input
            id="admin-user-display-name"
            className={inputClass}
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            required
            maxLength={60}
          />
        </div>
        <div>
          <label htmlFor="admin-user-email" className="mb-1 block text-xs font-medium text-secondary">
            Email
          </label>
          <input
            id="admin-user-email"
            type="email"
            className={inputClass}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            maxLength={254}
          />
        </div>
        <div>
          <label htmlFor="admin-user-username" className="mb-1 block text-xs font-medium text-secondary">
            Username
          </label>
          <input
            id="admin-user-username"
            className={inputClass}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            required
            minLength={3}
            maxLength={32}
            pattern="[A-Za-z0-9_]+"
          />
        </div>
        {mode === "create" ? (
          <div>
            <label htmlFor="admin-user-password" className="mb-1 block text-xs font-medium text-secondary">
              Temporary password
            </label>
            <input
              id="admin-user-password"
              type="password"
              autoComplete="new-password"
              className={inputClass}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={10}
              maxLength={128}
            />
            <p className="mt-1 text-[11px] text-secondary">10–128 characters; avoid common or placeholder phrases.</p>
          </div>
        ) : (
          <>
            <div>
              <label htmlFor="admin-user-bio" className="mb-1 block text-xs font-medium text-secondary">
                Bio
              </label>
              <textarea
                id="admin-user-bio"
                className={textareaClass}
                rows={2}
                maxLength={300}
                value={bio}
                onChange={(e) => setBio(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="admin-user-status" className="mb-1 block text-xs font-medium text-secondary">
                Status text
              </label>
              <input
                id="admin-user-status"
                className={inputClass}
                maxLength={120}
                value={statusText}
                onChange={(e) => setStatusText(e.target.value)}
              />
            </div>
          </>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="admin-user-role" className="mb-1 block text-xs font-medium text-secondary">
              Role
            </label>
            <select
              id="admin-user-role"
              className={`${selectClass} w-full`}
              value={role}
              onChange={(e) => setRole(e.target.value as AdminRole)}
            >
              <option value="USER">User</option>
              <option value="SUPER_ADMIN">Super admin</option>
            </select>
          </div>
          <label className="mt-5 flex items-center gap-2 text-sm text-main">
            <input
              type="checkbox"
              checked={emailVerified}
              onChange={(e) => setEmailVerified(e.target.checked)}
            />
            Email verified
          </label>
        </div>
      </form>
    </Modal>
  );
}

function PasswordModal({
  user,
  onClose,
  onDone,
}: {
  user: AdminUser;
  onClose: () => void;
  onDone: (revoked: number) => void;
}) {
  const queryClient = useQueryClient();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: async () => {
      const res = await api.patch<{ revokedSessions: number }>(`/api/admin/users/${user.id}`, { password });
      return res.revokedSessions ?? 0;
    },
    onSuccess: (revoked) => {
      void queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
      onDone(revoked);
      onClose();
    },
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <Modal
      title={`Reset password for ${user.displayName}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className={secondaryButtonClass} onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            form="admin-password-form"
            className={primaryButtonClass}
            disabled={mutation.isPending}
          >
            {mutation.isPending ? "Updating…" : "Reset password"}
          </button>
        </>
      }
    >
      <ErrorBanner message={error} />
      <p className="mb-3 text-sm text-secondary">
        Setting a new password immediately revokes all of this user&apos;s sessions and disconnects their realtime
        sockets.
      </p>
      <form
        id="admin-password-form"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          mutation.mutate();
        }}
      >
        <label htmlFor="admin-new-password" className="mb-1 block text-xs font-medium text-secondary">
          New password
        </label>
        <input
          id="admin-new-password"
          type="password"
          autoComplete="new-password"
          className={inputClass}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
          minLength={10}
          maxLength={128}
        />
        <p className="mt-1 text-[11px] text-secondary">10–128 characters; avoid common or placeholder phrases.</p>
      </form>
    </Modal>
  );
}

function SuspendModal({
  user,
  onClose,
  onDone,
}: {
  user: AdminUser;
  onClose: () => void;
  onDone: (revoked: number) => void;
}) {
  const queryClient = useQueryClient();
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: async () => {
      const res = await api.patch<{ revokedSessions: number }>(`/api/admin/users/${user.id}`, {
        suspended: true,
        suspendedReason: reason.trim() || "Suspended by administrator",
      });
      return res.revokedSessions ?? 0;
    },
    onSuccess: (revoked) => {
      void queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "overview"] });
      onDone(revoked);
      onClose();
    },
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <Modal
      title={`Suspend ${user.displayName}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className={secondaryButtonClass} onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            form="admin-suspend-form"
            className={dangerButtonClass}
            disabled={mutation.isPending}
          >
            {mutation.isPending ? "Suspending…" : "Suspend user"}
          </button>
        </>
      }
    >
      <ErrorBanner message={error} />
      <p className="mb-3 text-sm text-secondary">
        Suspending blocks sign-in, API access and realtime connections immediately. All active sessions will be revoked.
      </p>
      <form
        id="admin-suspend-form"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          mutation.mutate();
        }}
      >
        <label htmlFor="admin-suspend-reason" className="mb-1 block text-xs font-medium text-secondary">
          Reason (shown in audit log)
        </label>
        <textarea
          id="admin-suspend-reason"
          className={textareaClass}
          rows={3}
          maxLength={300}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="Suspended by administrator"
        />
      </form>
    </Modal>
  );
}
