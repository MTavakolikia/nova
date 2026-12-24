"use client";

import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { api } from "@/lib/api";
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
import type { AdminConversation } from "../types";

interface ConversationsResponse {
  conversations: AdminConversation[];
  total: number;
  page: number;
  limit: number;
  pages: number;
}

type Dialog =
  | { kind: "edit"; conversation: AdminConversation }
  | { kind: "confirm"; title: string; message: string; confirmLabel: string; danger?: boolean; run: () => Promise<void> };

const TYPE_LABELS: Record<string, string> = {
  PRIVATE: "Private",
  GROUP: "Group",
  CHANNEL: "Channel",
  SAVED: "Saved",
};

export function ConversationsTab() {
  const queryClient = useQueryClient();
  const [q, setQ] = useState("");
  const [type, setType] = useState("");
  const [status, setStatus] = useState<"all" | "active" | "deleted">("all");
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
    if (type) params.set("type", type);
    return params.toString();
  }, [page, status, type, debouncedQ]);

  const { data, isLoading, error: queryError, isFetching, refetch } = useAdminQuery<ConversationsResponse>(
    ["admin", "conversations", query],
    `/api/admin/conversations?${query}`
  );

  function invalidate() {
    void queryClient.invalidateQueries({ queryKey: ["admin", "conversations"] });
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

  const conversations = data?.conversations ?? [];

  return (
    <div className="space-y-4">
      <Panel
        title="Conversations"
        description="Inspect chats, edit metadata and hide abusive conversations."
        actions={
          <button
            type="button"
            className={secondaryButtonClass}
            onClick={() => void refetch()}
            disabled={isFetching}
            aria-label="Refresh conversations"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} /> Refresh
          </button>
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
            placeholder="Search title, description or ID…"
            aria-label="Search conversations"
            className={`${inputClass} max-w-xs flex-1`}
          />
          <select
            value={type}
            onChange={(e) => {
              setType(e.target.value);
              setPage(1);
            }}
            aria-label="Filter by conversation type"
            className={selectClass}
          >
            <option value="">All types</option>
            <option value="PRIVATE">Private</option>
            <option value="GROUP">Group</option>
            <option value="CHANNEL">Channel</option>
            <option value="SAVED">Saved</option>
          </select>
          <select
            value={status}
            onChange={(e) => {
              setStatus(e.target.value as typeof status);
              setPage(1);
            }}
            aria-label="Filter by conversation status"
            className={selectClass}
          >
            <option value="all">All statuses</option>
            <option value="active">Active</option>
            <option value="deleted">Deleted</option>
          </select>
        </div>

        {isLoading ? (
          <Loading label="Loading conversations…" />
        ) : conversations.length === 0 ? (
          <p className="py-8 text-center text-sm text-secondary">No conversations match these filters.</p>
        ) : (
          <>
            <TableWrap>
              <thead>
                <tr>
                  <Th>Conversation</Th>
                  <Th>Type</Th>
                  <Th>Participants</Th>
                  <Th>Activity</Th>
                  <Th>Status</Th>
                  <Th className="text-end">Actions</Th>
                </tr>
              </thead>
              <tbody>
                {conversations.map((c) => (
                  <tr key={c.id}>
                    <Td>
                      <div className="min-w-[180px]">
                        <p className="font-medium text-main">{c.title || "(untitled)"}</p>
                        {c.description && (
                          <p className="line-clamp-2 max-w-[280px] text-xs text-secondary">{c.description}</p>
                        )}
                        <p className="text-[11px] text-secondary">ID {c.id}</p>
                      </div>
                    </Td>
                    <Td>
                      <Badge tone={c.type === "CHANNEL" ? "accent" : "neutral"}>
                        {TYPE_LABELS[c.type] ?? c.type}
                      </Badge>
                    </Td>
                    <Td>
                      <p className="text-xs text-main">
                        {c._count.members} members · {c._count.messages} messages
                      </p>
                      <p className="text-[11px] text-secondary">
                        {c.createdBy ? `Created by @${c.createdBy.username}` : "System"}
                      </p>
                    </Td>
                    <Td className="whitespace-nowrap text-xs text-secondary">
                      <p>Created {formatDateTime(c.createdAt)}</p>
                      <p>Last {formatDateTime(c.lastMessageAt)}</p>
                    </Td>
                    <Td>
                      {c.deletedAt ? (
                        <div>
                          <Badge tone="danger">Deleted</Badge>
                          <p className="mt-1 text-[11px] text-secondary">{formatDateTime(c.deletedAt)}</p>
                        </div>
                      ) : (
                        <Badge tone="success">Active</Badge>
                      )}
                    </Td>
                    <Td>
                      <div className="flex min-w-[150px] flex-wrap justify-end gap-1.5">
                        {c.deletedAt ? (
                          <button
                            type="button"
                            className={secondaryButtonClass}
                            onClick={() =>
                              setDialog({
                                kind: "confirm",
                                title: "Restore conversation",
                                message: `Restore "${c.title || c.id}" and make it visible to members again?`,
                                confirmLabel: "Restore",
                                run: async () => {
                                  await api.post(`/api/admin/conversations/${c.id}/restore`);
                                  notify("Conversation restored");
                                },
                              })
                            }
                          >
                            Restore
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              className={secondaryButtonClass}
                              onClick={() => setDialog({ kind: "edit", conversation: c })}
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              className={dangerButtonClass}
                              onClick={() =>
                                setDialog({
                                  kind: "confirm",
                                  title: "Delete conversation",
                                  message: `Hide "${c.title || c.id}" from all members? Messages are preserved for audit and the conversation can be restored.`,
                                  confirmLabel: "Delete",
                                  danger: true,
                                  run: async () => {
                                    await api.delete(`/api/admin/conversations/${c.id}`);
                                    notify("Conversation deleted");
                                  },
                                })
                              }
                            >
                              Delete
                            </button>
                          </>
                        )}
                      </div>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </TableWrap>
            <Pagination page={data?.page ?? 1} pages={data?.pages ?? 1} total={data?.total ?? 0} onPage={setPage} />
          </>
        )}
      </Panel>

      {dialog?.kind === "edit" && (
        <EditConversationModal
          conversation={dialog.conversation}
          onClose={() => setDialog(null)}
          onDone={(message) => notify(message)}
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

function EditConversationModal({
  conversation,
  onClose,
  onDone,
}: {
  conversation: AdminConversation;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const queryClient = useQueryClient();
  const [title, setTitle] = useState(conversation.title ?? "");
  const [description, setDescription] = useState(conversation.description ?? "");
  const [error, setError] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: () =>
      api.patch(`/api/admin/conversations/${conversation.id}`, {
        ...(title.trim() ? { title: title.trim() } : {}),
        description: description.trim(),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["admin", "conversations"] });
      onDone("Conversation updated");
      onClose();
    },
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <Modal
      title="Edit conversation"
      onClose={onClose}
      footer={
        <>
          <button type="button" className={secondaryButtonClass} onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            form="admin-conversation-form"
            className={primaryButtonClass}
            disabled={mutation.isPending}
          >
            {mutation.isPending ? "Saving…" : "Save changes"}
          </button>
        </>
      }
    >
      <ErrorBanner message={error} />
      <form
        id="admin-conversation-form"
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          if (!title.trim()) {
            setError("Title cannot be empty");
            return;
          }
          mutation.mutate();
        }}
      >
        <div>
          <label htmlFor="admin-conversation-title" className="mb-1 block text-xs font-medium text-secondary">
            Title
          </label>
          <input
            id="admin-conversation-title"
            className={inputClass}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={100}
            required
          />
        </div>
        <div>
          <label htmlFor="admin-conversation-description" className="mb-1 block text-xs font-medium text-secondary">
            Description
          </label>
          <textarea
            id="admin-conversation-description"
            className={textareaClass}
            rows={3}
            maxLength={500}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>
      </form>
    </Modal>
  );
}
