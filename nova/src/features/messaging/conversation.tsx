"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Paperclip, Send, Smile, MoreVertical, Bot, Radio, Users, Bookmark, X, Loader2, Clock, CheckCheck, Check, AlertCircle, Pin, MessageSquare } from "lucide-react";
import { api } from "@/lib/api";
import { useSessionStore, useRealtimeStore } from "@/stores/session-store";
import { t, formatDateTime, formatDay } from "@/lib/i18n";
import { initialsOf, avatarGradient, cn, formatBytes, formatDuration } from "@/lib/utils";
import {
  useConversationDetail, useMessages, useReadMarker, useTypingSender, uploadFile,
  type ChatMessage, type ConversationDetail,
} from "@/hooks/use-app-data";
import { getWs } from "@/hooks/use-ws";
import { MessageBubble } from "./message-bubble";
import { ConversationMenu } from "./conversation-menu";

const EMOJIS = ["👍", "❤️", "😂", "😮", "😢", "🙏", "🔥", "🎉"];

export function ConversationView({
  conversationId,
  onBack,
  onOpenAi,
}: {
  conversationId: string | null;
  onBack: () => void;
  onOpenAi: () => void;
}) {
  const locale = useSessionStore((s) => s.locale);
  const user = useSessionStore((s) => s.user);
  const { data: detail } = useConversationDetail(conversationId);
  const { data: messagesData, isLoading } = useMessages(conversationId);
  const messages = messagesData?.messages ?? [];
  const realtime = useRealtimeStore();

  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [editing, setEditing] = useState<ChatMessage | null>(null);
  const [draftText, setDraftText] = useState("");
  const [sending, setSending] = useState(false);
  const [scheduledFor, setScheduledFor] = useState<string>("");

  const scrollRef = useRef<HTMLDivElement>(null);
  const lastSeq = useMemo(() => (messages.length > 0 ? Math.max(...messages.map((m) => m.seq)) : null), [messages]);
  useReadMarker(conversationId, lastSeq);

  // Save/load draft per conversation
  useEffect(() => {
    setReplyTo(null);
    setEditing(null);
    setDraftText("");
    if (!conversationId) return;
    api.get<{ draft: { content: string } }>(`/api/conversations/${conversationId}/draft`)
      .then((res) => {
        if (res.draft.content) setDraftText(res.draft.content);
      })
      .catch(() => {});
  }, [conversationId]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, conversationId]);

  const typingSender = useTypingSender(conversationId);
  const [typingActive, setTypingActive] = useState(false);
  // Re-evaluate typing freshness on a timer (never read Date.now() during render)
  useEffect(() => {
    if (!conversationId) return;
    const evaluate = () => {
      const ts = realtime.typing.get(conversationId);
      setTypingActive(ts !== undefined && Date.now() - ts < 4000);
    };
    evaluate();
    const timer = setInterval(evaluate, 1500);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId]);

  if (!conversationId) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
        <MessageSquareEmpty />
        <h3 className="text-base font-medium text-main">{t(locale, "emptyChatTitle")}</h3>
        <p className="max-w-xs text-sm text-secondary">{t(locale, "emptyChatBody")}</p>
        <p className="mt-4 max-w-md rounded-lg bg-secondary px-4 py-2 text-xs text-secondary">
          🔒 {t(locale, "e2eeUnavailable")}
        </p>
      </div>
    );
  }

  const conv = detail?.conversation;
  const me = detail?.me;
  const otherMember = detail?.members.find((m) => m.user.id !== user?.id);
  const isOnline = otherMember ? realtime.onlineIds.has(otherMember.user.id) : false;
  const canPost = conv?.type !== "CHANNEL" || me?.role === "OWNER" || me?.role === "ADMIN";

  async function saveDraft(content: string) {
    if (!conversationId) return;
    api.put(`/api/conversations/${conversationId}/draft`, { content }).catch(() => {});
  }

  async function send() {
    if (!conversationId || (!draftText.trim() && !replyTo)) return;
    setSending(true);
    const text = draftText.trim();
    setDraftText("");
    try {
      if (editing) {
        await api.patch(`/api/messages/${editing.id}`, { content: text });
        setEditing(null);
      } else {
        await api.post(`/api/conversations/${conversationId}/messages`, {
          type: "TEXT",
          content: text,
          replyToId: replyTo?.id,
          ...(scheduledFor ? { scheduledFor: new Date(scheduledFor).toISOString() } : {}),
        });
        setReplyTo(null);
        setScheduledFor("");
      }
      saveDraft("");
    } catch (err) {
      // Restore text on failure so nothing is lost
      setDraftText(text);
      console.error("send failed", err);
    } finally {
      setSending(false);
    }
  }

  async function attach(file: File) {
    if (!conversationId) return;
    setSending(true);
    try {
      const asset = await uploadFile(file);
      await api.post(`/api/conversations/${conversationId}/messages`, {
        type: asset.mimeType.startsWith("image/") ? "IMAGE" : "DOCUMENT",
        content: "",
        attachmentIds: [asset.id],
      });
    } catch (err) {
      console.error("upload failed", err);
    } finally {
      setSending(false);
    }
  }

  const grouped = groupByDay(messages, locale);

  return (
    <div className="flex h-full flex-col">
      {/* Header */}
      <header className="flex items-center gap-3 border-b border-app bg-app px-4 py-2.5">
        <button type="button" onClick={onBack} className="md:hidden rounded-lg p-1.5 text-secondary hover:bg-tertiary" aria-label="Back">
          <ArrowLeft className="h-5 w-5 rtl:rotate-180" />
        </button>
        <div className={cn("flex h-10 w-10 items-center justify-center rounded-full bg-gradient-to-br text-sm font-semibold text-white", avatarGradient(conversationId))}>
          {conv?.avatarFileId ? (
            <img src={`/api/files/${conv.avatarFileId}?inline=1`} alt="" className="h-full w-full rounded-full object-cover" />
          ) : conv?.type === "SAVED" ? (
            <Bookmark className="h-4 w-4" />
          ) : conv?.type === "GROUP" ? (
            <Users className="h-4 w-4" />
          ) : conv?.type === "CHANNEL" ? (
            <Radio className="h-4 w-4" />
          ) : (
            initialsOf(conv?.title ?? otherMember?.user.displayName ?? "?")
          )}
        </div>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-sm font-semibold text-main">
            {conv?.title ?? otherMember?.user.displayName ?? ""}
          </h2>
          <p className="truncate text-xs text-secondary">
            {typingActive
              ? t(locale, "typing")
              : conv?.type === "PRIVATE" && otherMember
                ? isOnline
                  ? t(locale, "online")
                  : `@${otherMember.user.username}`
                : conv?.type === "GROUP" || conv?.type === "CHANNEL"
                  ? `${detail?.members.length ?? 0} ${t(locale, "members")}`
                  : ""}
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenAi}
          className="rounded-lg p-2 text-secondary hover:bg-tertiary hover:text-accent"
          title={t(locale, "aiAssistant")}
        >
          <Bot className="h-5 w-5" />
        </button>
        {conv && me && <ConversationMenu detail={detail as ConversationDetail} onLeave={onBack} />}
      </header>

      {conv?.type === "CHANNEL" && (
        <div className="flex items-center gap-2 bg-secondary px-4 py-1.5 text-xs text-secondary">
          <Radio className="h-3.5 w-3.5" />
          {canPost ? "Broadcast mode — you can post" : "Only admins can post in this channel"}
        </div>
      )}

      {/* Messages */}
      <div ref={scrollRef} className="nova-scroll flex-1 overflow-y-auto px-4 py-3">
        {isLoading && (
          <div className="flex h-32 items-center justify-center">
            <Loader2 className="h-6 w-6 animate-spin text-secondary" />
          </div>
        )}
        {grouped.map(({ day, items }) => (
          <div key={day}>
            <div className="my-3 text-center">
              <span className="rounded-full bg-tertiary px-3 py-1 text-xs text-secondary">{day}</span>
            </div>
            {items.map((m) => (
              <MessageBubble
                key={m.id}
                message={m}
                isOwn={m.sender?.id === user?.id}
                isChannel={conv?.type === "CHANNEL"}
                onReply={() => setReplyTo(m)}
                onEdit={() => {
                  setEditing(m);
                  setDraftText(m.content);
                }}
                onDelete={async () => {
                  await api.delete(`/api/messages/${m.id}`, { forAll: true }).catch(() => {});
                }}
                onReact={async (emoji: string) => {
                  await api.post(`/api/messages/${m.id}`, { action: "react", emoji }).catch(() => {});
                }}
                onPin={async () => {
                  const pinned = Boolean((m.payload as { pinned?: boolean } | null)?.pinned);
                  await api.post(`/api/messages/${m.id}`, { action: "pin", pinned: !pinned }).catch(() => {});
                }}
              />
            ))}
          </div>
        ))}
        {typingActive && (
          <div className="flex items-center gap-1 px-2 py-1 text-secondary">
            <span className="typing-dot h-1.5 w-1.5 rounded-full bg-secondary" />
            <span className="typing-dot h-1.5 w-1.5 rounded-full bg-secondary" style={{ animationDelay: "0.15s" }} />
            <span className="typing-dot h-1.5 w-1.5 rounded-full bg-secondary" style={{ animationDelay: "0.3s" }} />
          </div>
        )}
      </div>

      {/* Reply / edit preview */}
      {(replyTo || editing) && (
        <div className="mx-4 mb-1 flex items-center gap-2 rounded-lg bg-secondary px-3 py-2 text-sm">
          <div className="min-w-0 flex-1 border-s-2 border-accent ps-2">
            <p className="text-xs font-medium text-accent">{editing ? t(locale, "edit") : t(locale, "reply")}</p>
            <p className="truncate text-xs text-secondary">
              {editing ? editing.content : replyTo?.content || replyTo?.type || ""}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setReplyTo(null);
              if (editing) {
                setEditing(null);
                setDraftText("");
              }
            }}
            aria-label="Cancel"
          >
            <X className="h-4 w-4 text-secondary" />
          </button>
        </div>
      )}

      {/* Composer */}
      {canPost ? (
        <div className="border-t border-app px-4 py-2.5">
          <div className="flex items-end gap-2">
            <label className="cursor-pointer rounded-full p-2 text-secondary hover:bg-tertiary" title={t(locale, "attachFile")}>
              <Paperclip className="h-5 w-5" />
              <input
                type="file"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) attach(f);
                  e.target.value = "";
                }}
              />
            </label>
            <textarea
              value={draftText}
              rows={1}
              onChange={(e) => {
                setDraftText(e.target.value);
                typingSender.sendTyping();
                saveDraftDebounced(() => saveDraft(e.target.value));
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  send();
                }
              }}
              placeholder={t(locale, "typeMessage")}
              className="max-h-40 min-h-[42px] flex-1 resize-none rounded-2xl bg-tertiary px-4 py-2.5 text-sm text-main outline-none focus:ring-2 focus:ring-accent/30"
            />
            <div className="flex items-center gap-1">
              <EmojiBar onPick={async (emoji) => {
                setDraftText((v) => v + emoji);
                typingSender.sendTyping();
              }} />
              <input
                type="datetime-local"
                value={scheduledFor}
                onChange={(e) => setScheduledFor(e.target.value)}
                title={t(locale, "scheduled")}
                className="w-36 rounded-lg bg-tertiary px-2 py-1.5 text-xs text-secondary outline-none"
              />
              <button
                type="button"
                onClick={send}
                disabled={sending || !draftText.trim()}
                className="rounded-full bg-accent p-2.5 text-white transition-opacity hover:opacity-90 disabled:opacity-40"
                aria-label={t(locale, "send")}
              >
                {sending ? <Loader2 className="h-5 w-5 animate-spin" /> : scheduledFor ? <Clock className="h-5 w-5" /> : <Send className="h-5 w-5 rtl:-scale-x-100" />}
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="border-t border-app px-4 py-3 text-center text-sm text-secondary">
          🔕 Broadcast-only channel
        </div>
      )}
    </div>
  );
}

function MessageSquareEmpty() {
  return <MessageSquare className="h-10 w-10 text-secondary opacity-40" />;
}

function EmojiBar({ onPick }: { onPick: (emoji: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <button type="button" onClick={() => setOpen((v) => !v)} className="rounded-full p-2 text-secondary hover:bg-tertiary" aria-label="Emoji">
        <Smile className="h-5 w-5" />
      </button>
      {open && (
        <div className="absolute bottom-12 end-0 z-10 grid grid-cols-4 gap-1 rounded-xl bg-app p-2 shadow-lg border border-app">
          {EMOJIS.map((e) => (
            <button
              key={e}
              type="button"
              className="rounded-lg p-1.5 text-xl hover:bg-tertiary"
              onClick={() => {
                onPick(e);
                setOpen(false);
              }}
            >
              {e}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

let draftTimer: ReturnType<typeof setTimeout> | null = null;
function saveDraftDebounced(fn: () => void) {
  if (draftTimer) clearTimeout(draftTimer);
  draftTimer = setTimeout(fn, 800);
}

function groupByDay(messages: ChatMessage[], locale: "en" | "fa") {
  const groups = new Map<string, ChatMessage[]>();
  const today = new Date();
  const yesterday = new Date(today.getTime() - 86400000);
  for (const m of messages) {
    const d = new Date(m.createdAt);
    let label = formatDay(m.createdAt, locale);
    if (d.toDateString() === today.toDateString()) label = t(locale, "today");
    else if (d.toDateString() === yesterday.toDateString()) label = t(locale, "yesterday");
    const arr = groups.get(label) ?? [];
    arr.push(m);
    groups.set(label, arr);
  }
  return [...groups.entries()].map(([day, items]) => ({ day, items }));
}
