"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Paperclip, Send, Smile, MoreVertical, Bot, Radio, Users, Bookmark, X, Loader2, Clock, Pin, MessageSquare, Forward, Flag } from "lucide-react";
import { api } from "@/lib/api";
import { useSessionStore, useRealtimeStore } from "@/stores/session-store";
import { t, formatDateTime, formatDay } from "@/lib/i18n";
import { initialsOf, avatarGradient, cn, truncate } from "@/lib/utils";
import {
  useConversationDetail, useMessages, useReadMarker, useTypingSender, useConversationRoom, uploadFile,
  type ChatMessage, type ChatSummary,
} from "@/hooks/use-app-data";
import { MessageBubble } from "./message-bubble";
import { ConversationMenu } from "./conversation-menu";

const EMOJIS = ["👍", "❤️", "😂", "😮", "😢", "🙏", "🔥", "🎉"];

export function ConversationView({
  conversationId,
  onBack,
  onLeft,
  onOpenAi,
}: {
  conversationId: string | null;
  onBack: () => void;
  onLeft: () => void;
  onOpenAi: () => void;
}) {
  const locale = useSessionStore((s) => s.locale);
  const user = useSessionStore((s) => s.user);
  const queryClient = useQueryClient();
  const { data: detail } = useConversationDetail(conversationId);
  const { data: messagesData, isLoading } = useMessages(conversationId);
  const messages = useMemo(() => messagesData?.messages ?? [], [messagesData]);
  const realtime = useRealtimeStore();
  useConversationRoom(conversationId);

  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [editing, setEditing] = useState<ChatMessage | null>(null);
  const [draftText, setDraftText] = useState("");
  const [sending, setSending] = useState(false);
  const [scheduledFor, setScheduledFor] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [forwardTarget, setForwardTarget] = useState<ChatMessage | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const draftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSeq = useMemo(() => (messages.length > 0 ? Math.max(...messages.map((m) => m.seq)) : null), [messages]);
  useReadMarker(conversationId, lastSeq);

  const { data: forwardData } = useQuery({
    queryKey: ["conversations", "forward"],
    queryFn: () => api.get<{ conversations: ChatSummary[] }>("/api/conversations?filter=all"),
    enabled: Boolean(forwardTarget),
  });

  function flash(text: string) {
    setNotice(text);
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => setNotice(null), 2500);
  }

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    };
  }, []);

  // Save/load draft per conversation
  useEffect(() => {
    let cancelled = false;
    if (draftTimerRef.current) {
      clearTimeout(draftTimerRef.current);
      draftTimerRef.current = null;
    }
    setReplyTo(null);
    setEditing(null);
    setDraftText("");
    setError(null);
    setScheduledFor("");
    if (!conversationId) return;
    api.get<{ draft: { content: string } }>(`/api/conversations/${conversationId}/draft`)
      .then((res) => {
        if (!cancelled && res.draft.content) setDraftText(res.draft.content);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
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
      const ts = useRealtimeStore.getState().typing.get(conversationId);
      setTypingActive(ts !== undefined && Date.now() - ts < 4000);
    };
    evaluate();
    const timer = setInterval(evaluate, 1000);
    return () => clearInterval(timer);
  }, [conversationId]);

  if (!conversationId) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
        <MessageSquare className="h-10 w-10 text-secondary opacity-40" />
        <h3 className="text-base font-medium text-main">{t(locale, "emptyChatTitle")}</h3>
        <p className="max-w-xs text-sm text-secondary">{t(locale, "emptyChatBody")}</p>
        <p className="mt-4 max-w-md rounded-lg bg-secondary px-4 py-2 text-xs text-secondary">
          {t(locale, "e2eeUnavailable")}
        </p>
      </div>
    );
  }

  const conv = detail?.conversation;
  const me = detail?.me;
  const otherMember = detail?.members.find((m) => m.user.id !== user?.id);
  const isOnline = otherMember ? realtime.onlineIds.has(otherMember.user.id) : false;
  const canPost = conv?.type !== "CHANNEL" || me?.role === "OWNER" || me?.role === "ADMIN";
  const pinnedMessage = [...messages].reverse().find((m) => !m.deletedAt && m.pinned);

  function saveDraft(content: string) {
    if (!conversationId) return;
    api.put(`/api/conversations/${conversationId}/draft`, { content }).catch(() => {});
  }

  function saveDraftDebounced(content: string) {
    if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
    draftTimerRef.current = setTimeout(() => {
      draftTimerRef.current = null;
      saveDraft(content);
    }, 800);
  }

  function refreshMessages() {
    queryClient.invalidateQueries({ queryKey: ["messages", conversationId] });
    queryClient.invalidateQueries({ queryKey: ["conversations"] });
  }

  async function send() {
    if (!conversationId || sending) return;
    const text = draftText.trim();
    if (!text) return;
    setSending(true);
    setError(null);
    if (draftTimerRef.current) {
      clearTimeout(draftTimerRef.current);
      draftTimerRef.current = null;
    }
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
      setDraftText("");
      saveDraft("");
      refreshMessages();
    } catch (err) {
      // Restore text on failure so nothing is lost
      setError(err instanceof Error ? err.message : t(locale, "errorGeneric"));
      setDraftText((cur) => cur || text);
    } finally {
      setSending(false);
    }
  }

  async function attach(file: File) {
    if (!conversationId) return;
    setSending(true);
    setError(null);
    try {
      const asset = await uploadFile(file);
      await api.post(`/api/conversations/${conversationId}/messages`, {
        type: asset.mimeType.startsWith("image/") ? "IMAGE" : "DOCUMENT",
        content: "",
        attachmentIds: [asset.id],
        ...(replyTo ? { replyToId: replyTo.id } : {}),
      });
      setReplyTo(null);
      refreshMessages();
    } catch (err) {
      setError(err instanceof Error ? err.message : t(locale, "uploadFailed"));
    } finally {
      setSending(false);
    }
  }

  async function forwardTo(targetConversationId: string) {
    if (!forwardTarget) return;
    try {
      await api.post(`/api/messages/${forwardTarget.id}`, {
        action: "forward",
        targetConversationIds: [targetConversationId],
      });
      queryClient.invalidateQueries({ queryKey: ["conversations"] });
      if (targetConversationId === conversationId) refreshMessages();
      flash(t(locale, "forwarded"));
      setForwardTarget(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : t(locale, "errorGeneric"));
      setForwardTarget(null);
    }
  }

  async function reportMessage(messageId: string) {
    try {
      await api.post("/api/contacts", {
        action: "report",
        targetType: "MESSAGE",
        targetId: messageId,
        reason: "Reported from chat",
      });
      flash(t(locale, "reported"));
    } catch (err) {
      setError(err instanceof Error ? err.message : t(locale, "errorGeneric"));
    }
  }

  const grouped = groupByDay(messages, locale);
  const forwardTargets = (forwardData?.conversations ?? []).filter((c) => c.id !== conversationId);

  return (
    <div className="flex h-full flex-col">
      {/* Header */}
      <header className="flex items-center gap-3 border-b border-app bg-app px-4 py-2.5">
        <button type="button" onClick={onBack} className="md:hidden rounded-lg p-1.5 text-secondary hover:bg-tertiary" aria-label="Back">
          <ArrowLeft className="h-5 w-5 rtl:rotate-180" />
        </button>
        <div className={cn("flex h-10 w-10 items-center justify-center rounded-full bg-gradient-to-br text-sm font-semibold text-white", avatarGradient(conversationId))}>
          {conv?.avatarFileId ? (
            // eslint-disable-next-line @next/next/no-img-element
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
        {conv && me && <ConversationMenu detail={detail} onLeave={onLeft} />}
      </header>

      {conv?.type === "CHANNEL" && (
        <div className="flex items-center gap-2 bg-secondary px-4 py-1.5 text-xs text-secondary">
          <Radio className="h-3.5 w-3.5" />
          {canPost ? "Broadcast mode — you can post" : "Only admins can post in this channel"}
        </div>
      )}

      {pinnedMessage && (
        <div className="flex items-center gap-2 border-b border-app bg-secondary px-4 py-1.5 text-xs">
          <Pin className="h-3.5 w-3.5 shrink-0 text-accent" />
          <span className="min-w-0 flex-1 truncate text-secondary">
            <span className="font-medium text-main">{t(locale, "pin")}: </span>
            {truncate(pinnedMessage.content || pinnedMessage.type, 120)}
          </span>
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
                onReply={() => {
                  setReplyTo(m);
                  setEditing(null);
                }}
                onEdit={() => {
                  setEditing(m);
                  setReplyTo(null);
                  setDraftText(m.content);
                }}
                onDelete={async () => {
                  await api.delete(`/api/messages/${m.id}`, { forAll: true }).catch(() => {});
                  refreshMessages();
                }}
                onReact={async (emoji: string) => {
                  await api.post(`/api/messages/${m.id}`, { action: "react", emoji }).catch(() => {});
                  refreshMessages();
                }}
                onPin={async () => {
                  await api.post(`/api/messages/${m.id}`, { action: "pin", pinned: !m.pinned }).catch(() => {});
                  refreshMessages();
                }}
                onForward={() => setForwardTarget(m)}
                onReport={() => void reportMessage(m.id)}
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

      {notice && (
        <div role="status" className="mx-4 mb-1 rounded-lg bg-accent/10 px-3 py-1.5 text-xs text-accent">
          {notice}
        </div>
      )}
      {error && (
        <div role="alert" className="mx-4 mb-1 flex items-center justify-between gap-2 rounded-lg bg-danger/10 px-3 py-1.5 text-xs text-danger">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} aria-label="Dismiss error">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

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
                  if (f) void attach(f);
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
                saveDraftDebounced(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void send();
                }
              }}
              placeholder={t(locale, "typeMessage")}
              aria-label={t(locale, "typeMessage")}
              className="max-h-40 min-h-[42px] flex-1 resize-none rounded-2xl bg-tertiary px-4 py-2.5 text-sm text-main outline-none focus:ring-2 focus:ring-accent/30"
            />
            <div className="flex items-center gap-1">
              <EmojiBar
                onPick={(emoji) => {
                  setDraftText((v) => v + emoji);
                  typingSender.sendTyping();
                }}
              />
              <input
                type="datetime-local"
                value={scheduledFor}
                onChange={(e) => setScheduledFor(e.target.value)}
                title={t(locale, "scheduled")}
                aria-label={t(locale, "scheduled")}
                className="w-36 rounded-lg bg-tertiary px-2 py-1.5 text-xs text-secondary outline-none"
              />
              <button
                type="button"
                onClick={() => void send()}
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
          Broadcast-only channel
        </div>
      )}

      {/* Forward picker */}
      {forwardTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-label={t(locale, "forward")}
          onClick={() => setForwardTarget(null)}
        >
          <div className="w-full max-w-sm rounded-2xl border border-app bg-app p-4 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <div className="mb-3 flex items-center gap-2">
              <Forward className="h-4 w-4 text-accent" />
              <h3 className="flex-1 text-sm font-semibold text-main">{t(locale, "forward")}</h3>
              <button type="button" onClick={() => setForwardTarget(null)} aria-label={t(locale, "cancel")}>
                <X className="h-4 w-4 text-secondary" />
              </button>
            </div>
            <div className="nova-scroll max-h-72 overflow-y-auto">
              {forwardTargets.length === 0 && <p className="px-2 py-4 text-sm text-secondary">{t(locale, "noChats")}</p>}
              {forwardTargets.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => void forwardTo(c.id)}
                  className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-start hover:bg-tertiary"
                >
                  <div className={cn("flex h-9 w-9 items-center justify-center rounded-full bg-gradient-to-br text-xs font-semibold text-white", avatarGradient(c.id))}>
                    {c.type === "SAVED" ? <Bookmark className="h-4 w-4" /> : c.type === "GROUP" ? <Users className="h-4 w-4" /> : c.type === "CHANNEL" ? <Radio className="h-4 w-4" /> : initialsOf(c.title ?? "?")}
                  </div>
                  <span className="truncate text-sm text-main">{c.title ?? t(locale, "privateMessages")}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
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

void formatDateTime;
void MoreVertical;
void Flag;
