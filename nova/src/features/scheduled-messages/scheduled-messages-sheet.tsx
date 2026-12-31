"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, Clock, Send, Pencil, Trash2, RefreshCw, AlertCircle } from "lucide-react";
import { api, ApiClientError } from "@/lib/api";
import { useSessionStore } from "@/stores/session-store";
import { Modal } from "@/components/ui/modal";
import { Button, ConfirmDialog, EmptyState, IconButton, LoadingState, toast } from "@/components/ui/primitives";
import { formatScheduleSummary } from "./schedule-utils";
import { ScheduleMessageModal } from "./schedule-message-modal";

export interface ScheduledMessageItem {
  id: string;
  conversationId: string;
  type: string;
  content: string;
  scheduledFor: string;
  silent?: boolean;
  createdAt: string;
  conversation: {
    id: string;
    type: string;
    title: string | null;
  };
}

/** Management view for pending scheduled messages: view/edit/reschedule/send now/delete. */
export function ScheduledMessagesSheet({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const locale = useSessionStore((s) => s.locale);
  const user = useSessionStore((s) => s.user);
  const queryClient = useQueryClient();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editTarget, setEditTarget] = useState<ScheduledMessageItem | null>(null);
  const [editContent, setEditContent] = useState("");
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [rescheduleTarget, setRescheduleTarget] = useState<ScheduledMessageItem | null>(null);
  const [rescheduleBusy, setRescheduleBusy] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ScheduledMessageItem | null>(null);

  const { data, isLoading, isError, refetch, isFetching } = useQuery({
    queryKey: ["scheduled-messages"],
    queryFn: () => api.get<{ messages: ScheduledMessageItem[] }>("/api/messages/scheduled"),
    enabled: open,
  });
  const items = data?.messages ?? [];

  function errorMessage(err: unknown): string {
    if (err instanceof ApiClientError) return err.message;
    return err instanceof Error ? err.message : "Something went wrong";
  }

  async function refreshAll() {
    await queryClient.invalidateQueries({ queryKey: ["scheduled-messages"] });
    await queryClient.invalidateQueries({ queryKey: ["messages"] });
    await queryClient.invalidateQueries({ queryKey: ["conversations"] });
  }

  async function sendNow(item: ScheduledMessageItem) {
    setBusyId(item.id);
    setError(null);
    try {
      await api.post(`/api/messages/scheduled/${item.id}`, { action: "send_now" });
      await refreshAll();
      toast({ title: "Message sent", description: "Your scheduled message was published now.", tone: "success" });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyId(null);
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    setBusyId(deleteTarget.id);
    setError(null);
    try {
      await api.delete(`/api/messages/scheduled/${deleteTarget.id}`);
      await refreshAll();
      setDeleteTarget(null);
      toast({ title: "Scheduled message deleted", tone: "info" });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyId(null);
    }
  }

  async function submitEdit() {
    if (!editTarget) return;
    if (!editContent.trim()) {
      setEditError("Message content cannot be empty.");
      return;
    }
    setEditBusy(true);
    setEditError(null);
    try {
      await api.patch(`/api/messages/scheduled/${editTarget.id}`, { content: editContent.trim() });
      await refreshAll();
      setEditTarget(null);
      toast({ title: "Scheduled message updated", tone: "success" });
    } catch (err) {
      setEditError(errorMessage(err));
    } finally {
      setEditBusy(false);
    }
  }

  async function submitReschedule(iso: string) {
    if (!rescheduleTarget) return;
    setRescheduleBusy(true);
    setError(null);
    try {
      await api.patch(`/api/messages/scheduled/${rescheduleTarget.id}`, { scheduledFor: iso });
      await refreshAll();
      setRescheduleTarget(null);
      toast({ title: "Schedule updated", tone: "success" });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setRescheduleBusy(false);
    }
  }

  return (
    <>
      <Modal
        open={open}
        onClose={onClose}
        label="Scheduled messages"
        panelClassName="max-w-xl p-0"
      >
        <div className="flex items-center gap-3 border-b border-app px-5 py-4">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent/10 text-accent">
            <CalendarClock className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-semibold text-main">Scheduled messages</h2>
            <p className="text-xs text-secondary">Pending messages only you can see until they&apos;re sent.</p>
          </div>
          <IconButton
            label="Refresh scheduled messages"
            tooltip="Refresh"
            size="sm"
            onClick={() => void refetch()}
            disabled={isFetching}
          >
            <RefreshCw className={isFetching ? "h-4 w-4 animate-spin" : "h-4 w-4"} />
          </IconButton>
          <IconButton label="Close" size="sm" onClick={onClose}>
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </IconButton>
        </div>

        <div className="nova-scroll max-h-[min(65dvh,32rem)] overflow-y-auto px-4 py-3">
          {error && (
            <div role="alert" className="mb-3 flex items-start gap-2 rounded-xl bg-danger/10 px-3 py-2 text-xs text-danger">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="min-w-0 flex-1">{error}</span>
              <button type="button" onClick={() => setError(null)} aria-label="Dismiss error" className="rounded p-0.5">
                <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <path d="M18 6 6 18M6 6l12 12" />
                </svg>
              </button>
            </div>
          )}
          {isLoading ? (
            <LoadingState label="Loading scheduled messages…" />
          ) : isError ? (
            <EmptyState
              icon={<AlertCircle className="h-6 w-6" aria-hidden="true" />}
              title="Couldn't load scheduled messages"
              description="Check your connection and try again."
              action={<Button size="sm" variant="secondary" onClick={() => void refetch()}>Retry</Button>}
            />
          ) : items.length === 0 ? (
            <EmptyState
              icon={<CalendarClock className="h-6 w-6" aria-hidden="true" />}
              title="Nothing scheduled"
              description="Schedule a message from the composer's options and it will appear here until it's sent."
            />
          ) : (
            <ul className="space-y-2">
              {items.map((item) => {
                const when = new Date(item.scheduledFor);
                const working = busyId === item.id;
                return (
                  <li key={item.id} className="rounded-2xl border border-app bg-app p-3">
                    <div className="flex items-start gap-2">
                      <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent">
                        <Clock className="h-4 w-4" aria-hidden="true" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-medium text-main">
                          {item.conversation.title || "Conversation"}
                          <span className="ms-1.5 font-normal text-secondary">
                            · {formatScheduleSummary(when, locale)}
                          </span>
                        </p>
                        <p className="mt-1 whitespace-pre-wrap break-words text-sm text-main">
                          {item.content || `[${item.type}]`}
                        </p>
                        {item.silent && <p className="mt-1 text-[10px] text-secondary">Silent delivery</p>}
                      </div>
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-app pt-2">
                      <Button
                        size="sm"
                        variant="primary"
                        disabled={working}
                        loading={working}
                        icon={<Send className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden="true" />}
                        onClick={() => void sendNow(item)}
                      >
                        Send now
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={working}
                        icon={<CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />}
                        onClick={() => setRescheduleTarget(item)}
                      >
                        Reschedule
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={working}
                        icon={<Pencil className="h-3.5 w-3.5" aria-hidden="true" />}
                        onClick={() => {
                          setEditTarget(item);
                          setEditContent(item.content);
                          setEditError(null);
                        }}
                      >
                        Edit
                      </Button>
                      <Button
                        size="sm"
                        variant="danger"
                        disabled={working}
                        icon={<Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
                        onClick={() => setDeleteTarget(item)}
                      >
                        Delete
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </Modal>

      {/* Edit content modal */}
      <Modal
        open={editTarget !== null}
        onClose={() => !editBusy && setEditTarget(null)}
        label="Edit scheduled message"
        panelClassName="max-w-md p-5"
        dismissible={!editBusy}
      >
        {editTarget && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submitEdit();
            }}
            className="space-y-3"
          >
            <h2 className="text-base font-semibold text-main">Edit scheduled message</h2>
            <p className="text-xs text-secondary">Changes apply before the message is delivered.</p>
            <label htmlFor="edit-scheduled-content" className="sr-only">
              Message
            </label>
            <textarea
              id="edit-scheduled-content"
              value={editContent}
              onChange={(e) => setEditContent(e.target.value)}
              rows={4}
              maxLength={20000}
              data-autofocus
              className="nova-input min-h-[6rem] resize-y"
            />
            {editError && <p role="alert" className="text-xs text-danger">{editError}</p>}
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setEditTarget(null)} disabled={editBusy}>Cancel</Button>
              <Button type="submit" variant="primary" loading={editBusy} disabled={editBusy}>Save</Button>
            </div>
          </form>
        )}
      </Modal>

      {/* Reschedule modal */}
      {rescheduleTarget && (
        <ScheduleMessageModal
          open={rescheduleTarget !== null}
          onClose={() => !rescheduleBusy && setRescheduleTarget(null)}
          onConfirm={submitReschedule}
          content={rescheduleTarget.content}
          conversationTitle={rescheduleTarget.conversation.title ?? "Conversation"}
          senderName={user?.displayName ?? "You"}
          senderId={user?.id}
          initialDate={new Date(rescheduleTarget.scheduledFor)}
          title="Reschedule message"
          confirmLabel="Update schedule"
          pending={rescheduleBusy}
        />
      )}

      <ConfirmDialog
        open={deleteTarget !== null}
        title="Delete scheduled message?"
        message="This message will not be sent. This can't be undone."
        confirmLabel="Delete"
        danger
        pending={busyId !== null}
        onClose={() => setDeleteTarget(null)}
        onConfirm={async () => {
          await confirmDelete();
          setDeleteTarget(null);
        }}
      />
    </>
  );
}
