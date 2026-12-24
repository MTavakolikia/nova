"use client";

import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { api } from "@/lib/api";
import { useAdminQuery, useDebouncedValue, errorMessage } from "../hooks";
import {
  Badge,
  ConfirmDialog,
  ErrorBanner,
  Feedback,
  Loading,
  Pagination,
  Panel,
  TableWrap,
  Td,
  Th,
  dangerButtonClass,
  inputClass,
  secondaryButtonClass,
  selectClass,
  formatDateTime,
} from "../shared";
import type { AdminMessage } from "../types";

interface MessagesResponse {
  messages: AdminMessage[];
  total: number;
  page: number;
  limit: number;
  pages: number;
}

type Pending =
  | { kind: "delete"; message: AdminMessage }
  | { kind: "restore"; message: AdminMessage };

export function MessagesTab() {
  const queryClient = useQueryClient();
  const [q, setQ] = useState("");
  const [conversationId, setConversationId] = useState("");
  const [senderId, setSenderId] = useState("");
  const [status, setStatus] = useState<"all" | "active" | "deleted">("all");
  const [page, setPage] = useState(1);
  const [pending, setPending] = useState<Pending | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const debouncedQ = useDebouncedValue(q);

  const query = useMemo(() => {
    const params = new URLSearchParams();
    params.set("page", String(page));
    params.set("limit", "25");
    params.set("status", status);
    if (debouncedQ.trim()) params.set("q", debouncedQ.trim());
    if (conversationId.trim()) params.set("conversationId", conversationId.trim());
    if (senderId.trim()) params.set("senderId", senderId.trim());
    return params.toString();
  }, [page, status, debouncedQ, conversationId, senderId]);

  const { data, isLoading, error: queryError, isFetching, refetch } = useAdminQuery<MessagesResponse>(
    ["admin", "messages", query],
    `/api/admin/messages?${query}`
  );

  function invalidate() {
    void queryClient.invalidateQueries({ queryKey: ["admin", "messages"] });
    void queryClient.invalidateQueries({ queryKey: ["admin", "overview"] });
  }

  async function mutatePending() {
    if (!pending) return;
    setError(null);
    try {
      await api.patch(`/api/admin/messages/${pending.message.id}`, {
        deleted: pending.kind === "delete",
      });
      setFeedback(pending.kind === "delete" ? "Message deleted" : "Message restored");
      invalidate();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(null);
    }
  }

  const messages = data?.messages ?? [];

  return (
    <div className="space-y-4">
      <Panel
        title="Messages"
        description="Search message content and moderate abusive or leaked content."
        actions={
          <button
            type="button"
            className={secondaryButtonClass}
            onClick={() => void refetch()}
            disabled={isFetching}
            aria-label="Refresh messages"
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
            placeholder="Search content, ID or sender…"
            aria-label="Search messages"
            className={`${inputClass} max-w-xs flex-1`}
          />
          <input
            value={conversationId}
            onChange={(e) => {
              setConversationId(e.target.value);
              setPage(1);
            }}
            placeholder="Conversation ID"
            aria-label="Filter by conversation ID"
            className={`${inputClass} w-48`}
          />
          <input
            value={senderId}
            onChange={(e) => {
              setSenderId(e.target.value);
              setPage(1);
            }}
            placeholder="Sender user ID"
            aria-label="Filter by sender user ID"
            className={`${inputClass} w-48`}
          />
          <select
            value={status}
            onChange={(e) => {
              setStatus(e.target.value as typeof status);
              setPage(1);
            }}
            aria-label="Filter by message status"
            className={selectClass}
          >
            <option value="all">All statuses</option>
            <option value="active">Active</option>
            <option value="deleted">Deleted</option>
          </select>
        </div>

        {isLoading ? (
          <Loading label="Loading messages…" />
        ) : messages.length === 0 ? (
          <p className="py-8 text-center text-sm text-secondary">No messages match these filters.</p>
        ) : (
          <>
            <TableWrap>
              <thead>
                <tr>
                  <Th>Message</Th>
                  <Th>Sender</Th>
                  <Th>Conversation</Th>
                  <Th>Sent</Th>
                  <Th>Status</Th>
                  <Th className="text-end">Actions</Th>
                </tr>
              </thead>
              <tbody>
                {messages.map((m) => (
                  <tr key={m.id}>
                    <Td>
                      <div className="max-w-[340px]">
                        <p className="whitespace-pre-wrap break-words text-sm text-main">
                          {m.content || <span className="italic text-secondary">(empty)</span>}
                        </p>
                        <p className="mt-1 text-[11px] text-secondary">
                          #{m.seq} · {m.type} · ID {m.id}
                        </p>
                      </div>
                    </Td>
                    <Td>
                      {m.sender ? (
                        <div className="text-xs">
                          <p className="font-medium text-main">{m.sender.displayName}</p>
                          <p className="text-secondary">@{m.sender.username}</p>
                        </div>
                      ) : (
                        <span className="text-xs text-secondary">System</span>
                      )}
                    </Td>
                    <Td>
                      {m.conversation ? (
                        <div className="text-xs">
                          <p className="font-medium text-main">{m.conversation.title || "(untitled)"}</p>
                          <p className="text-secondary">
                            {m.conversation.type}
                            {m.conversation.deletedAt ? " · deleted" : ""}
                          </p>
                        </div>
                      ) : (
                        <span className="text-xs text-secondary">—</span>
                      )}
                    </Td>
                    <Td className="whitespace-nowrap text-xs text-secondary">
                      <p>{formatDateTime(m.createdAt)}</p>
                      {m.scheduledFor && <p>Scheduled {formatDateTime(m.scheduledFor)}</p>}
                      {m.editedAt && <p>Edited {formatDateTime(m.editedAt)}</p>}
                    </Td>
                    <Td>
                      {m.deletedAt ? (
                        <div>
                          <Badge tone="danger">Deleted</Badge>
                          <p className="mt-1 text-[11px] text-secondary">{formatDateTime(m.deletedAt)}</p>
                        </div>
                      ) : m.pinnedAt ? (
                        <Badge tone="accent">Pinned</Badge>
                      ) : (
                        <Badge tone="success">Active</Badge>
                      )}
                    </Td>
                    <Td>
                      <div className="flex justify-end">
                        {m.deletedAt ? (
                          <button
                            type="button"
                            className={secondaryButtonClass}
                            onClick={() => setPending({ kind: "restore", message: m })}
                          >
                            Restore
                          </button>
                        ) : (
                          <button
                            type="button"
                            className={dangerButtonClass}
                            onClick={() => setPending({ kind: "delete", message: m })}
                          >
                            Delete
                          </button>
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

      {pending && (
        <ConfirmDialog
          title={pending.kind === "delete" ? "Delete message" : "Restore message"}
          message={
            pending.kind === "delete"
              ? "Hide this message for all members? It remains in the database for audit and can be restored."
              : "Restore this message so members can see it again?"
          }
          confirmLabel={pending.kind === "delete" ? "Delete message" : "Restore message"}
          danger={pending.kind === "delete"}
          onClose={() => setPending(null)}
          onConfirm={mutatePending}
        />
      )}
    </div>
  );
}
