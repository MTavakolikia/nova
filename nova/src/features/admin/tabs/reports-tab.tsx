"use client";

import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { api } from "@/lib/api";
import { useAdminQuery, errorMessage } from "../hooks";
import {
  Badge,
  ConfirmDialog,
  ErrorBanner,
  Feedback,
  Loading,
  Modal,
  Pagination,
  Panel,
  primaryButtonClass,
  secondaryButtonClass,
  selectClass,
  textareaClass,
  formatDateTime,
} from "../shared";
import type { AdminReport, ReportStatus } from "../types";

interface ReportsResponse {
  reports: AdminReport[];
  total: number;
  page: number;
  limit: number;
  pages: number;
}

type Dialog =
  | { kind: "resolve"; report: AdminReport; status: "RESOLVED" | "DISMISSED" }
  | { kind: "reopen"; report: AdminReport };

export function ReportsTab() {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<"" | ReportStatus>("OPEN");
  const [targetType, setTargetType] = useState("");
  const [page, setPage] = useState(1);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const query = useMemo(() => {
    const params = new URLSearchParams();
    params.set("page", String(page));
    params.set("limit", "25");
    if (status) params.set("status", status);
    if (targetType) params.set("targetType", targetType);
    return params.toString();
  }, [page, status, targetType]);

  const { data, isLoading, error: queryError, isFetching, refetch } = useAdminQuery<ReportsResponse>(
    ["admin", "reports", query],
    `/api/admin/reports?${query}`
  );

  function invalidate() {
    void queryClient.invalidateQueries({ queryKey: ["admin", "reports"] });
    void queryClient.invalidateQueries({ queryKey: ["admin", "overview"] });
    void queryClient.invalidateQueries({ queryKey: ["admin", "audit"] });
  }

  const reports = data?.reports ?? [];

  return (
    <div className="space-y-4">
      <Panel
        title="Reports"
        description="Triage user-submitted reports. Every resolution is recorded in the audit log."
        actions={
          <button
            type="button"
            className={secondaryButtonClass}
            onClick={() => void refetch()}
            disabled={isFetching}
            aria-label="Refresh reports"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} /> Refresh
          </button>
        }
      >
        <Feedback message={feedback} />
        <ErrorBanner message={error ?? (queryError ? errorMessage(queryError) : null)} />

        <div className="mb-4 flex flex-wrap gap-2">
          <select
            value={status}
            onChange={(e) => {
              setStatus(e.target.value as "" | ReportStatus);
              setPage(1);
            }}
            aria-label="Filter by report status"
            className={selectClass}
          >
            <option value="OPEN">Open</option>
            <option value="RESOLVED">Resolved</option>
            <option value="DISMISSED">Dismissed</option>
            <option value="">All statuses</option>
          </select>
          <select
            value={targetType}
            onChange={(e) => {
              setTargetType(e.target.value);
              setPage(1);
            }}
            aria-label="Filter by report target"
            className={selectClass}
          >
            <option value="">All targets</option>
            <option value="USER">User</option>
            <option value="MESSAGE">Message</option>
            <option value="CONVERSATION">Conversation</option>
          </select>
        </div>

        {isLoading ? (
          <Loading label="Loading reports…" />
        ) : reports.length === 0 ? (
          <p className="py-8 text-center text-sm text-secondary">No reports match these filters.</p>
        ) : (
          <>
            <div className="space-y-3">
              {reports.map((r) => (
                <article key={r.id} className="rounded-2xl border border-app bg-secondary p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge
                        tone={r.status === "OPEN" ? "warning" : r.status === "RESOLVED" ? "success" : "neutral"}
                      >
                        {r.status}
                      </Badge>
                      <Badge tone="accent">{r.targetType}</Badge>
                      <span className="text-xs text-secondary">{formatDateTime(r.createdAt)}</span>
                      <span className="text-[11px] text-secondary">Report {r.id}</span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {r.status === "OPEN" ? (
                        <>
                          <button
                            type="button"
                            className={primaryButtonClass}
                            onClick={() => setDialog({ kind: "resolve", report: r, status: "RESOLVED" })}
                          >
                            Resolve
                          </button>
                          <button
                            type="button"
                            className={secondaryButtonClass}
                            onClick={() => setDialog({ kind: "resolve", report: r, status: "DISMISSED" })}
                          >
                            Dismiss
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className={secondaryButtonClass}
                          onClick={() => setDialog({ kind: "reopen", report: r })}
                        >
                          Reopen
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="mt-3 grid gap-3 md:grid-cols-2">
                    <div className="rounded-xl bg-tertiary p-3 text-sm">
                      <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-secondary">
                        Reporter
                      </p>
                      {r.reporter ? (
                        <p className="text-main">
                          {r.reporter.displayName}{" "}
                          <span className="text-xs text-secondary">@{r.reporter.username}</span>
                        </p>
                      ) : (
                        <p className="text-secondary">Unknown user</p>
                      )}
                      <p className="mt-1 whitespace-pre-wrap text-xs text-secondary">{r.reason}</p>
                    </div>

                    <div className="rounded-xl bg-tertiary p-3 text-sm">
                      <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-secondary">
                        Reported target
                      </p>
                      <TargetPreview report={r} />
                    </div>
                  </div>

                  {r.status !== "OPEN" && (
                    <div className="mt-3 rounded-xl bg-tertiary p-3 text-xs text-secondary">
                      <p>
                        {r.status === "RESOLVED" ? "Resolved" : "Dismissed"} {formatDateTime(r.resolvedAt)}
                        {r.resolvedBy ? ` by ${r.resolvedBy.displayName} (@${r.resolvedBy.username})` : ""}
                      </p>
                      {r.resolutionNote && <p className="mt-1 text-main">Note: {r.resolutionNote}</p>}
                    </div>
                  )}
                </article>
              ))}
            </div>
            <Pagination page={data?.page ?? 1} pages={data?.pages ?? 1} total={data?.total ?? 0} onPage={setPage} />
          </>
        )}
      </Panel>

      {dialog?.kind === "resolve" && (
        <ResolveModal
          report={dialog.report}
          status={dialog.status}
          onClose={() => setDialog(null)}
          onDone={(message) => {
            setFeedback(message);
            setError(null);
            invalidate();
          }}
        />
      )}
      {dialog?.kind === "reopen" && (
        <ConfirmDialog
          title="Reopen report"
          message="Return this report to the open queue for another review?"
          confirmLabel="Reopen report"
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            setError(null);
            try {
              await api.patch(`/api/admin/reports/${dialog.report.id}`, { status: "OPEN" });
              setFeedback("Report reopened");
              invalidate();
            } catch (err) {
              setError(errorMessage(err));
            } finally {
              setDialog(null);
            }
          }}
        />
      )}
    </div>
  );
}

function TargetPreview({ report }: { report: AdminReport }) {
  const target = report.target;
  if (!target.exists) {
    return <p className="text-xs text-secondary">Target no longer exists ({report.targetId})</p>;
  }
  if (report.targetType === "USER") {
    return (
      <div>
        <p className="text-main">
          {String(target.displayName ?? "Unknown")}{" "}
          <span className="text-xs text-secondary">@{String(target.username ?? "")}</span>
        </p>
        <p className="text-xs text-secondary">{String(target.email ?? "")}</p>
        <div className="mt-1 flex flex-wrap gap-1">
          {target.suspendedAt ? <Badge tone="warning">Suspended</Badge> : null}
          {target.deletedAt ? <Badge tone="danger">Deleted</Badge> : null}
          {target.role === "SUPER_ADMIN" ? <Badge tone="accent">Super admin</Badge> : null}
        </div>
      </div>
    );
  }
  if (report.targetType === "MESSAGE") {
    const sender = target.sender as { displayName?: string; username?: string } | null | undefined;
    const conversation = target.conversation as { title?: string; type?: string } | null | undefined;
    return (
      <div>
        <p className="whitespace-pre-wrap break-words text-main">
          {String(target.content ?? "") || "(empty message)"}
        </p>
        <p className="mt-1 text-xs text-secondary">
          {sender ? `${sender.displayName} (@${sender.username})` : "System"}
          {conversation ? ` · ${conversation.title || "(untitled)"} (${conversation.type})` : ""}
        </p>
        {target.deletedAt ? <Badge tone="danger">Deleted message</Badge> : null}
      </div>
    );
  }
  return (
    <div>
      <p className="text-main">
        {String(target.title ?? "") || "(untitled)"}{" "}
        <span className="text-xs text-secondary">{String(target.type ?? "")}</span>
      </p>
      {target.description ? (
        <p className="mt-1 whitespace-pre-wrap break-words text-xs text-secondary">
          {String(target.description)}
        </p>
      ) : null}
      {target.deletedAt ? <Badge tone="danger">Deleted conversation</Badge> : null}
    </div>
  );
}

function ResolveModal({
  report,
  status,
  onClose,
  onDone,
}: {
  report: AdminReport;
  status: "RESOLVED" | "DISMISSED";
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const queryClient = useQueryClient();
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: () =>
      api.patch(`/api/admin/reports/${report.id}`, {
        status,
        resolutionNote: note.trim(),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["admin", "reports"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "overview"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "audit"] });
      onDone(status === "RESOLVED" ? "Report resolved" : "Report dismissed");
      onClose();
    },
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <Modal
      title={status === "RESOLVED" ? "Resolve report" : "Dismiss report"}
      onClose={onClose}
      footer={
        <>
          <button type="button" className={secondaryButtonClass} onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            form="admin-report-resolve-form"
            className={primaryButtonClass}
            disabled={mutation.isPending}
          >
            {mutation.isPending ? "Saving…" : status === "RESOLVED" ? "Resolve" : "Dismiss"}
          </button>
        </>
      }
    >
      <ErrorBanner message={error} />
      <p className="mb-3 text-sm text-secondary">
        {status === "RESOLVED"
          ? "Mark this report as actioned. Add an internal note describing what was done."
          : "Dismiss this report if it does not violate policy. Add an internal note for context."}
      </p>
      <form
        id="admin-report-resolve-form"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          mutation.mutate();
        }}
      >
        <label htmlFor="admin-report-note" className="mb-1 block text-xs font-medium text-secondary">
          Resolution note (optional)
        </label>
        <textarea
          id="admin-report-note"
          className={textareaClass}
          rows={3}
          maxLength={500}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </form>
    </Modal>
  );
}
