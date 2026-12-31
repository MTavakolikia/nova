"use client";

import { useEffect, useMemo, useState } from "react";
import { CalendarClock, Clock, Send, AlertCircle } from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/primitives";
import { cn, initialsOf, avatarGradient } from "@/lib/utils";
import {
  SCHEDULE_PRESETS, buildPresetDate, formatRelativeDay, formatScheduleSummary,
  fromLocalInputValue, timeZoneLabel, toLocalInputValue, validateSchedule,
  type SchedulePresetKey,
} from "./schedule-utils";

/**
 * Animated responsive scheduling dialog/bottom sheet.
 * - Real message preview (sender + target conversation + message text)
 * - Quick presets (Later today, Tomorrow, Tomorrow morning, Tomorrow evening, Custom)
 * - Local date/time picker with timezone label and past-date blocking
 * - Cancel / Schedule; focus trap, Escape and focus restore handled by Modal
 */
export function ScheduleMessageModal({
  open,
  onClose,
  onConfirm,
  content,
  conversationTitle,
  senderName,
  senderId,
  initialDate,
  title = "Schedule message",
  confirmLabel = "Schedule",
  pending = false,
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: (iso: string) => void | Promise<void>;
  content: string;
  conversationTitle: string;
  senderName: string;
  senderId?: string;
  initialDate?: Date | null;
  title?: string;
  confirmLabel?: string;
  pending?: boolean;
}) {
  const [dateInput, setDateInput] = useState("");
  const [preset, setPreset] = useState<SchedulePresetKey>("later_today");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [minValue, setMinValue] = useState("");

  const zone = useMemo(() => timeZoneLabel(), []);

  useEffect(() => {
    if (!open) return;
    const now = Date.now();
    const start = initialDate && initialDate.getTime() > now + 30_000 ? initialDate : buildPresetDate("later_today");
    setDateInput(toLocalInputValue(start));
    setMinValue(toLocalInputValue(new Date(now + 60_000)));
    setPreset("custom");
    setTouched(false);
    setBusy(false);
  }, [open, initialDate]);

  const selectedDate = useMemo(() => fromLocalInputValue(dateInput), [dateInput]);
  const validationError = useMemo(() => validateSchedule(selectedDate), [selectedDate]);
  const trimmed = content.trim();
  const hasContent = trimmed.length > 0;
  const showError = Boolean(validationError) && (touched || dateInput !== "");

  function applyPreset(key: Exclude<SchedulePresetKey, "custom">) {
    setPreset(key);
    setTouched(true);
    setDateInput(toLocalInputValue(buildPresetDate(key)));
  }

  async function submit() {
    setTouched(true);
    if (validationError || !hasContent || busy || pending) return;
    setBusy(true);
    try {
      await onConfirm(selectedDate.toISOString());
    } finally {
      setBusy(false);
    }
  }

  const working = busy || pending;

  return (
    <Modal
      open={open}
      onClose={() => !working && onClose()}
      label={title}
      dismissible={!working}
      closeOnBackdrop={!working}
      panelClassName="max-w-lg p-0"
    >
      <div className="flex items-start gap-3 border-b border-app px-5 py-4">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent/10 text-accent">
          <CalendarClock className="h-5 w-5" aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold text-main">{title}</h2>
          <p className="mt-0.5 text-xs text-secondary">
            Nova will deliver it automatically at the chosen time, even if you&apos;re offline.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          disabled={working}
          aria-label="Close"
          className="nova-btn nova-btn-ghost h-9 w-9 min-h-0 rounded-full p-0"
        >
          <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </div>

      <div className="nova-scroll max-h-[calc(92dvh-9rem)] space-y-4 overflow-y-auto px-5 py-4 md:max-h-[65dvh]">
        {/* Live message preview */}
        <section aria-label="Message preview">
          <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-secondary">Preview</p>
          <div className="rounded-2xl border border-app bg-secondary/60 p-3">
            <div className="mb-2 flex items-center gap-2">
              <div className={cn("flex h-7 w-7 items-center justify-center rounded-full bg-gradient-to-br text-[10px] font-semibold text-white", avatarGradient(senderId ?? senderName))}>
                {initialsOf(senderName || "?")}
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-medium text-main">{senderName || "You"}</p>
                <p className="truncate text-[11px] text-secondary">to {conversationTitle || "this conversation"}</p>
              </div>
              <span className="inline-flex items-center gap-1 rounded-full bg-accent/10 px-2 py-0.5 text-[10px] font-medium text-accent">
                <Clock className="h-3 w-3" aria-hidden="true" /> Scheduled
              </span>
            </div>
            <div className="rounded-2xl rounded-ss-sm bg-bubble-out px-3 py-2 text-sm text-main">
              {hasContent ? (
                <p className="whitespace-pre-wrap break-words">{trimmed.length > 600 ? `${trimmed.slice(0, 600)}…` : trimmed}</p>
              ) : (
                <p className="text-secondary">Type a message to preview it here.</p>
              )}
            </div>
          </div>
        </section>

        {/* Quick presets */}
        <section aria-label="Quick presets">
          <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-secondary">When</p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {SCHEDULE_PRESETS.map((p) => {
              const active = preset === p.key;
              const previewDate = buildPresetDate(p.key);
              return (
                <button
                  key={p.key}
                  type="button"
                  onClick={() => applyPreset(p.key)}
                  aria-pressed={active}
                  className={cn(
                    "flex min-h-[3.25rem] flex-col items-start justify-center gap-0.5 rounded-xl border px-3 py-2 text-start text-xs font-medium transition-colors",
                    active
                      ? "border-accent bg-accent/10 text-accent"
                      : "border-app bg-app text-main hover:bg-secondary"
                  )}
                >
                  <span className="flex items-center gap-1.5">
                    <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    {p.label}
                  </span>
                  <span className="text-[10px] font-normal text-secondary">
                    {formatRelativeDay(previewDate)} ·{" "}
                    {previewDate.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        {/* Custom date/time */}
        <section aria-label="Custom date and time">
          <label htmlFor="schedule-date-input" className="mb-1.5 block text-xs font-medium text-secondary">
            Date &amp; time <span className="text-secondary">(Custom)</span>
          </label>
          <input
            id="schedule-date-input"
            type="datetime-local"
            value={dateInput}
            min={minValue}
            onChange={(e) => {
              setPreset("custom");
              setTouched(true);
              setDateInput(e.target.value);
            }}
            aria-invalid={Boolean(validationError)}
            aria-describedby="schedule-timezone schedule-date-error"
            className="nova-input min-h-[2.75rem]"
          />
          <div id="schedule-timezone" className="mt-1.5 flex items-center gap-1.5 text-[11px] text-secondary">
            <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">Your timezone: {zone}</span>
          </div>
          {showError && validationError && (
            <p id="schedule-date-error" role="alert" className="mt-2 flex items-center gap-1.5 text-xs text-danger">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {validationError}
            </p>
          )}
          {!validationError && dateInput && (
            <p role="status" className="mt-2 rounded-lg bg-accent/10 px-3 py-2 text-xs text-accent">
              Scheduled for {formatScheduleSummary(selectedDate)} ({zone})
            </p>
          )}
        </section>

        {!hasContent && (
          <p className="rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400">
            Add a message in the composer before scheduling.
          </p>
        )}
      </div>

      <div className="flex flex-col-reverse gap-2 border-t border-app px-5 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] sm:flex-row sm:justify-end sm:pb-3">
        <Button variant="secondary" onClick={onClose} disabled={working}>
          Cancel
        </Button>
        <Button
          variant="primary"
          disabled={!hasContent || Boolean(validationError) || working}
          loading={working}
          icon={<Send className="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" />}
          onClick={() => void submit()}
        >
          {confirmLabel}
        </Button>
      </div>
    </Modal>
  );
}
