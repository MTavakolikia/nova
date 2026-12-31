"use client";

import { useState } from "react";
import {
  Check, CheckCheck, Clock, AlertCircle, Copy, Pencil, Pin, PinOff, Reply, Trash2,
  Forward, SmilePlus, Flag, RotateCcw, Sparkles, X, MoreHorizontal, BellOff,
} from "lucide-react";
import { useSessionStore } from "@/stores/session-store";
import { t, formatDateTime } from "@/lib/i18n";
import { initialsOf, avatarGradient, cn, formatBytes, formatDuration, truncate } from "@/lib/utils";
import { fileUrl } from "@/lib/api";
import type { ChatAttachment, ChatMessage } from "@/hooks/use-app-data";
import { RichText } from "@/components/ui/rich-text";
import { BottomSheet } from "@/components/ui/modal";
import { useLongPress } from "@/components/ui/primitives";
import { PollCard, ChecklistCard } from "./structured-message";

const QUICK_REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏", "🔥", "🎉"];

export function MessageBubble({
  message: m,
  isOwn,
  isChannel,
  onReply,
  onEdit,
  onDelete,
  onReact,
  onPin,
  onForward,
  onReport,
  onOpenImage,
  onAiAction,
  selectable = false,
  selected = false,
  onToggleSelect,
  deliveryStatus,
  onRetry,
  onDismissFailed,
}: {
  message: ChatMessage;
  isOwn: boolean;
  isChannel: boolean;
  onReply: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onReact: (emoji: string) => void;
  onPin: () => void;
  onForward: () => void;
  onReport: () => void;
  onOpenImage: (attachment: ChatAttachment) => void;
  onAiAction: () => void;
  selectable?: boolean;
  selected?: boolean;
  onToggleSelect?: () => void;
  deliveryStatus?: "sending" | "failed";
  onRetry?: () => void;
  onDismissFailed?: () => void;
}) {
  const locale = useSessionStore((s) => s.locale);
  const meId = useSessionStore((s) => s.user?.id);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const mine = meId === m.sender?.id;
  const isPending = m.id.startsWith("tmp-");
  const actionsEnabled = !selectable && !isPending && deliveryStatus !== "failed" && m.state !== "failed";
  const longPress = useLongPress(() => {
    if (actionsEnabled) setSheetOpen(true);
  }, 450);

  if (m.deletedAt || m.type === "SYSTEM") {
    return (
      <div className="my-1 flex justify-center">
        <span className="rounded-full bg-tertiary px-3 py-1 text-xs text-secondary">{t(locale, "deletedMessage")}</span>
      </div>
    );
  }

  const failed = deliveryStatus === "failed" || m.state === "failed";

  const stateIcon =
    deliveryStatus === "sending" ? (
      <Clock className="h-3.5 w-3.5 text-secondary" aria-label={t(locale, "pending")} />
    ) : m.state === "read" ? (
      <CheckCheck className="h-3.5 w-3.5 text-accent" />
    ) : m.state === "delivered" ? (
      <CheckCheck className="h-3.5 w-3.5 text-secondary" />
    ) : m.state === "sent" ? (
      <Check className="h-3.5 w-3.5 text-secondary" />
    ) : m.state === "failed" ? (
      <AlertCircle className="h-3.5 w-3.5 text-danger" />
    ) : (
      <Clock className="h-3.5 w-3.5 text-secondary" />
    );

  return (
    <div
      className={cn(
        "motion-message-enter group my-1 flex items-end gap-2",
        mine ? "justify-end" : "justify-start",
        selected && "rounded-2xl bg-accent/5"
      )}
      data-message-id={m.id}
      onMouseLeave={() => setPickerOpen(false)}
      {...(actionsEnabled ? longPress : {})}
    >
      {selectable && (
        <label className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center self-center rounded-lg border border-app bg-app">
          <input
            type="checkbox"
            checked={selected}
            onChange={() => onToggleSelect?.()}
            aria-label={`${t(locale, "selectMessages")}: ${truncate(m.content || m.type, 40)}`}
            className="h-4 w-4 accent-[var(--accent)]"
          />
        </label>
      )}

      {!mine && (
        <div className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br text-xs font-semibold text-white", avatarGradient(m.sender?.id ?? m.id))}>
          {initialsOf(m.sender?.displayName ?? "?")}
        </div>
      )}

      <div className="relative max-w-[75%]">
        {/* Hover / focus actions — CSS-driven so a message that mounts under the
            pointer (e.g. after an optimistic send persists) reveals its toolbar
            without requiring a fresh mouseenter event. */}
        {!selectable && !isPending && !failed && (
          <div className={cn("message-action-bar invisible absolute bottom-full z-10 mb-1 hidden gap-0.5 rounded-lg border border-app bg-app px-1 py-0.5 opacity-0 shadow-lg transition-opacity group-hover:visible group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100 md:flex", mine ? "end-2" : "start-2")}>
            <BubbleAction icon={Reply} label={t(locale, "reply")} onClick={onReply} />
            <BubbleAction icon={SmilePlus} label={t(locale, "react")} onClick={() => setPickerOpen((v) => !v)} />
            <BubbleAction icon={Sparkles} label={t(locale, "aiActions")} onClick={onAiAction} />
            {mine && <BubbleAction icon={Pencil} label={t(locale, "edit")} onClick={onEdit} />}
            <BubbleAction icon={Forward} label={t(locale, "forward")} onClick={onForward} />
            <BubbleAction
              icon={Copy}
              label={t(locale, "copy")}
              onClick={() => navigator.clipboard?.writeText(m.content).catch(() => {})}
            />
            {!isChannel && (
              <BubbleAction icon={m.pinned ? PinOff : Pin} label={m.pinned ? t(locale, "unpin") : t(locale, "pin")} onClick={onPin} />
            )}
            {!mine && <BubbleAction icon={Flag} label={t(locale, "report")} onClick={onReport} />}
            {mine && <BubbleAction icon={Trash2} label={t(locale, "delete")} onClick={onDelete} danger />}
          </div>
        )}

        {/* Reaction picker */}
        {pickerOpen && !selectable && !isPending && (
          <div className={cn("motion-reaction-pop absolute -top-12 z-20 flex gap-0.5 rounded-full border border-app bg-app px-2 py-1 shadow-lg", mine ? "end-0" : "start-0")}>
            {QUICK_REACTIONS.map((e) => (
              <button
                key={e}
                type="button"
                aria-label={`${t(locale, "react")} ${e}`}
                className="rounded-full p-1 text-base hover:bg-tertiary"
                onClick={() => {
                  setPickerOpen(false);
                  onReact(e);
                }}
              >
                {e}
              </button>
            ))}
          </div>
        )}

        <div
          tabIndex={selectable ? undefined : 0}
          className={cn(
            "message-bubble rounded-2xl px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-accent/40",
            mine ? "bg-bubble-out text-main rounded-ee-sm" : "bg-bubble-in text-main rounded-es-sm border border-app",
            failed && "border-danger/40"
          )}
          onClick={selectable ? () => onToggleSelect?.() : undefined}
        >
          {!mine && !isChannel && (
            <p className="mb-0.5 text-xs font-semibold text-accent">{m.sender?.displayName}</p>
          )}
          {m.forwardFromId && <p className="mb-0.5 text-xs text-secondary">↪ {t(locale, "forward")}</p>}

          {m.replyPreview && (
            <div className="mb-1 rounded-lg border-s-2 border-accent bg-black/5 px-2 py-1 dark:bg-white/5">
              <p className="text-xs font-medium text-accent">{m.replyPreview.senderName}</p>
              <p className="truncate text-xs text-secondary">{truncate(m.replyPreview.snippet, 80)}</p>
            </div>
          )}

          <MessageContent message={m} onOpenImage={onOpenImage} canClosePoll={mine} />

          <div className="mt-1 flex items-center justify-end gap-1 text-[10px] text-secondary">
            {m.pinned && <Pin className="h-3 w-3 text-accent" />}
            {m.editedAt && <span>{t(locale, "edited")}</span>}
            {m.scheduledFor && !m.deletedAt && (
              <span title={m.scheduledFor}>
                <Clock className="inline h-3 w-3" />
              </span>
            )}
            {m.silent && (
              <span title="Sent silently" aria-label="Sent silently">
                <BellOff className="inline h-3 w-3" />
              </span>
            )}
            <span>{formatDateTime(m.createdAt, locale)}</span>
            {mine && stateIcon}
            {actionsEnabled && (
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  setSheetOpen(true);
                }}
                aria-label="Message actions"
                title="Message actions"
                aria-haspopup="dialog"
                className="ms-0.5 rounded-full p-1 text-secondary transition-colors hover:bg-tertiary hover:text-main md:hidden"
              >
                <MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>

          {failed && onRetry && (
            <div className="mt-1 flex items-center justify-end gap-2 border-t border-app/60 pt-1 text-[11px] text-danger">
              <span>{t(locale, "failed")}</span>
              <button
                type="button"
                onClick={onRetry}
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-medium text-danger hover:bg-danger/10"
                aria-label={t(locale, "retry")}
              >
                <RotateCcw className="h-3 w-3" /> {t(locale, "retry")}
              </button>
              {onDismissFailed && (
                <button
                  type="button"
                  onClick={onDismissFailed}
                  className="rounded-md p-0.5 text-secondary hover:bg-tertiary"
                  aria-label={t(locale, "dismiss")}
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          )}

          {/* Reactions */}
          {m.reactions.length > 0 && (
            <div className="mt-1 flex flex-wrap gap-1">
              {m.reactions.map((r) => (
                <button
                  key={r.emoji}
                  type="button"
                  onClick={() => onReact(r.emoji)}
                  className={cn(
                    "flex items-center gap-1 rounded-full px-2 py-0.5 text-xs",
                    r.userIds.includes(meId ?? "") ? "bg-accent/20 text-accent" : "bg-tertiary text-secondary"
                  )}
                >
                  <span>{r.emoji}</span>
                  <span>{r.count}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Mobile / touch action sheet: long-press, right-click, or the explicit "Message actions" button */}
      {sheetOpen && (
        <BottomSheet open={sheetOpen} onClose={() => setSheetOpen(false)} title="Message actions">
          <div className="mb-3">
            <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-secondary">React</p>
            <div className="grid grid-cols-8 gap-1">
              {QUICK_REACTIONS.map((e) => (
                <button
                  key={e}
                  type="button"
                  aria-label={`${t(locale, "react")} ${e}`}
                  className="flex h-10 items-center justify-center rounded-xl text-xl transition-colors hover:bg-tertiary"
                  onClick={() => {
                    setSheetOpen(false);
                    onReact(e);
                  }}
                >
                  {e}
                </button>
              ))}
            </div>
          </div>
          <div className="space-y-1">
            <SheetAction icon={Reply} label={t(locale, "reply")} onClick={() => { setSheetOpen(false); onReply(); }} />
            <SheetAction icon={Sparkles} label={t(locale, "aiActions")} onClick={() => { setSheetOpen(false); onAiAction(); }} />
            {mine && <SheetAction icon={Pencil} label={t(locale, "edit")} onClick={() => { setSheetOpen(false); onEdit(); }} />}
            <SheetAction icon={Forward} label={t(locale, "forward")} onClick={() => { setSheetOpen(false); onForward(); }} />
            <SheetAction
              icon={Copy}
              label={t(locale, "copy")}
              onClick={() => {
                setSheetOpen(false);
                navigator.clipboard?.writeText(m.content).catch(() => {});
              }}
            />
            {!isChannel && (
              <SheetAction
                icon={m.pinned ? PinOff : Pin}
                label={m.pinned ? t(locale, "unpin") : t(locale, "pin")}
                onClick={() => { setSheetOpen(false); onPin(); }}
              />
            )}
            {!mine && <SheetAction icon={Flag} label={t(locale, "report")} onClick={() => { setSheetOpen(false); onReport(); }} />}
            {mine && <SheetAction icon={Trash2} label={t(locale, "delete")} danger onClick={() => { setSheetOpen(false); onDelete(); }} />}
          </div>
        </BottomSheet>
      )}
    </div>
  );
}

function SheetAction({
  icon: Icon,
  label,
  onClick,
  danger,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "nova-list-row w-full justify-start border border-transparent bg-secondary/40 text-start",
        danger ? "text-danger" : "text-main"
      )}
    >
      <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="text-sm font-medium">{label}</span>
    </button>
  );
}

function BubbleAction({
  icon: Icon,
  label,
  onClick,
  danger,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      className={cn("rounded-md p-1.5 text-secondary hover:bg-tertiary hover:text-main", danger && "hover:text-danger")}
    >
      <Icon className="h-3.5 w-3.5" />
    </button>
  );
}

/** Renders message content by type. All untrusted URLs open with rel=noopener. */
function MessageContent({
  message: m,
  onOpenImage,
  canClosePoll,
}: {
  message: ChatMessage;
  onOpenImage: (attachment: ChatAttachment) => void;
  canClosePoll?: boolean;
}) {
  const locale = useSessionStore((s) => s.locale);
  if (m.poll) {
    return (
      <PollCard
        messageId={m.id}
        conversationId={m.conversationId}
        poll={m.poll}
        canClose={Boolean(canClosePoll)}
      />
    );
  }
  if (m.checklist) {
    return <ChecklistCard messageId={m.id} conversationId={m.conversationId} checklist={m.checklist} />;
  }
  if (m.type === "IMAGE" || m.attachments.some((a) => a.kind === "IMAGE")) {
    const images = m.attachments.filter((a) => a.kind === "IMAGE");
    return (
      <div className="mb-1 space-y-1">
        {images.map((a) => (
          <button
            key={a.id}
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onOpenImage(a);
            }}
            className="block cursor-zoom-in overflow-hidden rounded-xl text-start"
            aria-label={`${t(locale, "imagePreview")}: ${a.name}`}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={fileUrl(a.fileId, true)}
              alt={a.name}
              loading="lazy"
              className="max-h-80 max-w-full rounded-xl object-cover transition-transform duration-200 hover:scale-[1.01]"
            />
          </button>
        ))}
        {m.content && <RichText text={m.content} entities={m.entities} />}
      </div>
    );
  }

  if (m.type === "VOICE" || m.attachments.some((a) => a.kind === "AUDIO")) {
    const audio = m.attachments.find((a) => a.kind === "AUDIO" || a.kind === "VOICE");
    if (audio) {
      return (
        <div className="mb-1">
          <audio controls preload="metadata" src={fileUrl(audio.fileId)} className="max-w-60" />
          {audio.duration ? <p className="text-xs text-secondary">{formatDuration(audio.duration)}</p> : null}
        </div>
      );
    }
  }

  const docs = m.attachments.filter((a) => a.kind !== "IMAGE" && a.kind !== "AUDIO" && a.kind !== "VOICE");
  if (docs.length > 0) {
    return (
      <div className="mb-1 space-y-1">
        {docs.map((a) => (
          <a
            key={a.id}
            href={fileUrl(a.fileId)}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-2 rounded-xl bg-tertiary px-3 py-2 text-xs hover:opacity-80"
          >
            <span className="text-lg">📎</span>
            <span className="min-w-0">
              <span className="block truncate font-medium text-main">{a.name}</span>
              <span className="text-secondary">{formatBytes(a.size)}</span>
            </span>
          </a>
        ))}
        {m.content && <RichText text={m.content} entities={m.entities} />}
      </div>
    );
  }

  // Rich text is persisted as plain text + safe entities; rendered via React
  // nodes only (no dangerouslySetInnerHTML), so raw HTML stays inert text.
  return <RichText text={m.content} entities={m.entities} className="text-sm" />;
}
