"use client";

import { useState } from "react";
import { Check, CheckCheck, Clock, AlertCircle, Copy, Pencil, Pin, PinOff, Reply, Trash2, Forward, SmilePlus, Flag, Users, Bookmark, Radio } from "lucide-react";
import { useSessionStore } from "@/stores/session-store";
import { t, formatDateTime } from "@/lib/i18n";
import { initialsOf, avatarGradient, cn, formatBytes, formatDuration, truncate } from "@/lib/utils";
import { fileUrl } from "@/lib/api";
import type { ChatMessage } from "@/hooks/use-app-data";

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
}) {
  const locale = useSessionStore((s) => s.locale);
  const meId = useSessionStore((s) => s.user?.id);
  const [showActions, setShowActions] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const mine = meId === m.sender?.id;

  if (m.deletedAt || m.type === "SYSTEM") {
    return (
      <div className="my-1 flex justify-center">
        <span className="rounded-full bg-tertiary px-3 py-1 text-xs text-secondary">{t(locale, "deletedMessage")}</span>
      </div>
    );
  }

  const stateIcon =
    m.state === "read" ? (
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
      className={cn("group my-1 flex items-end gap-2", mine ? "justify-end" : "justify-start")}
      onMouseEnter={() => setShowActions(true)}
      onMouseLeave={() => {
        setShowActions(false);
        setPickerOpen(false);
      }}
    >
      {!mine && (
        <div className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br text-xs font-semibold text-white", avatarGradient(m.sender?.id ?? m.id))}>
          {initialsOf(m.sender?.displayName ?? "?")}
        </div>
      )}

      <div className="relative max-w-[75%]">
        {/* Hover actions */}
        {showActions && (
          <div className={cn("absolute -top-4 z-10 flex gap-0.5 rounded-lg bg-app px-1 py-0.5 shadow border border-app", mine ? "end-2" : "start-2")}>
            <BubbleAction icon={Reply} label={t(locale, "reply")} onClick={onReply} />
            <BubbleAction icon={SmilePlus} label={t(locale, "react")} onClick={() => setPickerOpen((v) => !v)} />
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
        {pickerOpen && (
          <div className={cn("absolute -top-12 z-20 flex gap-0.5 rounded-full border border-app bg-app px-2 py-1 shadow-lg", mine ? "end-0" : "start-0")}>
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
          className={cn(
            "rounded-2xl px-3 py-2 text-sm shadow-sm",
            mine ? "bg-bubble-out text-main rounded-ee-sm" : "bg-bubble-in text-main rounded-es-sm border border-app"
          )}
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

          <MessageContent message={m} />

          <div className="mt-1 flex items-center justify-end gap-1 text-[10px] text-secondary">
            {m.pinned && <Pin className="h-3 w-3 text-accent" />}
            {m.editedAt && <span>{t(locale, "edited")}</span>}
            {m.scheduledFor && !m.deletedAt && (
              <span title={m.scheduledFor}>
                <Clock className="inline h-3 w-3" />
              </span>
            )}
            <span>{formatDateTime(m.createdAt, locale)}</span>
            {mine && stateIcon}
          </div>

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
    </div>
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
      className={cn("rounded-md p-1.5 text-secondary hover:bg-tertiary", danger && "hover:text-danger")}
    >
      <Icon className="h-3.5 w-3.5" />
    </button>
  );
}

/** Renders message content by type. All untrusted URLs open with rel=noopener. */
function MessageContent({ message: m }: { message: ChatMessage }) {
  if (m.type === "IMAGE" || m.attachments.some((a) => a.kind === "IMAGE")) {
    const images = m.attachments.filter((a) => a.kind === "IMAGE");
    return (
      <div className="mb-1 space-y-1">
        {images.map((a) => (
          <a key={a.id} href={fileUrl(a.fileId)} target="_blank" rel="noopener noreferrer">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={fileUrl(a.fileId, true)}
              alt={a.name}
              loading="lazy"
              className="max-h-80 max-w-full rounded-xl object-cover"
            />
          </a>
        ))}
        {m.content && <p className="whitespace-pre-wrap break-words">{m.content}</p>}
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
        {m.content && <p className="whitespace-pre-wrap break-words">{m.content}</p>}
      </div>
    );
  }

  if (m.type === "CODE" || /```/.test(m.content)) {
    return <CodeBlock content={m.content} />;
  }

  // Plain text with newline preservation; no raw HTML rendering (XSS-safe).
  return <p className="whitespace-pre-wrap break-words">{m.content}</p>;
}

function CodeBlock({ content }: { content: string }) {
  const parts = content.split(/```(?:\w+)?\n?/);
  return (
    <div className="space-y-1">
      {parts.map((p, i) =>
        i % 2 === 1 ? (
          <pre key={i} className="overflow-x-auto rounded-lg bg-tertiary p-2 text-xs">
            <code>{p}</code>
          </pre>
        ) : (
          <p key={i} className="whitespace-pre-wrap break-words">{p}</p>
        )
      )}
    </div>
  );
}

void Users;
void Bookmark;
void Radio;
