"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft, Paperclip, Send, Smile, Bot, Radio, Users, Bookmark, X, Loader2, Clock, Pin,
  MessageSquare, Forward, CheckSquare, Trash2, Sparkles, Download, ZoomIn, ZoomOut,
  Copy, Check, RotateCcw, FileText, Languages, BarChart3, ListChecks,
} from "lucide-react";
import { api, fileUrl } from "@/lib/api";
import { Modal } from "@/components/ui/modal";
import { useSessionStore, useRealtimeStore } from "@/stores/session-store";
import { t, formatDay } from "@/lib/i18n";
import { initialsOf, avatarGradient, cn, truncate } from "@/lib/utils";
import {
  useConversationDetail, useMessages, useReadMarker, useTypingSender, useConversationRoom,
  uploadFileWithProgress, type ChatAttachment, type ChatMessage, type ChatSummary,
} from "@/hooks/use-app-data";
import { MessageBubble } from "./message-bubble";
import { ConversationMenu } from "./conversation-menu";
import { StructuredComposer, type StructuredKind } from "./structured-composer";

const EMOJIS = ["👍", "❤️", "😂", "😮", "😢", "🙏", "🔥", "🎉"];

type MessagesPage = { messages: ChatMessage[]; hasMore: boolean };

interface PendingMessage {
  tempId: string;
  message: ChatMessage;
  payload: Record<string, unknown>;
  content: string;
  failed?: boolean;
  error?: string;
}

type AiActionKey = "rewrite" | "grammar" | "translate" | "summarize" | "smart_reply" | "summary_conversation";

interface AiDialogState {
  messageId?: string;
  text?: string;
  preview: string;
}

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
  const { data: messagesData, isLoading, loadOlder, loadingOlder } = useMessages(conversationId);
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
  const [forwardIds, setForwardIds] = useState<string[] | null>(null);
  const [structuredKind, setStructuredKind] = useState<StructuredKind | null>(null);

  // Optimistic send queue (failed items stay visible with retry/dismiss)
  const [pending, setPending] = useState<PendingMessage[]>([]);
  // Multi-select
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  // Upload progress
  const [uploadState, setUploadState] = useState<{
    file: File;
    progress: number;
    status: "uploading" | "sending" | "failed";
    error?: string;
  } | null>(null);
  const uploadAbortRef = useRef<AbortController | null>(null);
  // Media lightbox
  const [lightbox, setLightbox] = useState<ChatAttachment | null>(null);
  const [zoom, setZoom] = useState(1);
  // Contextual AI preview
  const [aiDialog, setAiDialog] = useState<AiDialogState | null>(null);
  const [aiRunning, setAiRunning] = useState<AiActionKey | null>(null);
  const [aiResult, setAiResult] = useState<{ result: string; provider: string; model: string } | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const draftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Scroll restoration / pagination anchor
  const scrollPositionsRef = useRef<Map<string, number>>(new Map());
  const nearBottomRef = useRef(true);
  const loadedConvRef = useRef<string | null>(null);
  const prevCountRef = useRef(0);
  const scrollAdjustRef = useRef<{ prevHeight: number; prevTop: number } | null>(null);

  const lastSeq = useMemo(() => (messages.length > 0 ? Math.max(...messages.map((m) => m.seq)) : null), [messages]);
  useReadMarker(conversationId, lastSeq);

  const { data: forwardData } = useQuery({
    queryKey: ["conversations", "forward"],
    queryFn: () => api.get<{ conversations: ChatSummary[] }>("/api/conversations?filter=all"),
    enabled: Boolean(forwardIds && forwardIds.length > 0),
  });

  const displayMessages = useMemo(() => {
    const optimistic = pending.map((p) =>
      p.failed ? ({ ...p.message, state: "failed" as const } satisfies ChatMessage) : p.message
    );
    return [...messages, ...optimistic].sort((a, b) => {
      if (a.createdAt === b.createdAt) return a.seq - b.seq;
      return a.createdAt.localeCompare(b.createdAt);
    });
  }, [messages, pending]);

  function flash(text: string) {
    setNotice(text);
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => setNotice(null), 2500);
  }

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
      uploadAbortRef.current?.abort();
    };
  }, []);

  // Save/load draft per conversation; reset transient state on switch
  useEffect(() => {
    let cancelled = false;
    if (draftTimerRef.current) {
      clearTimeout(draftTimerRef.current);
      draftTimerRef.current = null;
    }
    uploadAbortRef.current?.abort();
    uploadAbortRef.current = null;
    setReplyTo(null);
    setEditing(null);
    setDraftText("");
    setError(null);
    setScheduledFor("");
    setPending([]);
    setSelecting(false);
    setSelectedIds(new Set());
    setUploadState(null);
    setLightbox(null);
    setZoom(1);
    setAiDialog(null);
    setAiResult(null);
    setAiError(null);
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

  // Restore scroll per conversation, keep new messages pinned to bottom when near it.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (scrollAdjustRef.current) {
      const { prevHeight, prevTop } = scrollAdjustRef.current;
      scrollAdjustRef.current = null;
      el.scrollTop = el.scrollHeight - prevHeight + prevTop;
      prevCountRef.current = displayMessages.length;
      return;
    }
    if (!conversationId) {
      loadedConvRef.current = null;
      return;
    }
    if (isLoading || !messagesData) return;
    if (loadedConvRef.current !== conversationId) {
      loadedConvRef.current = conversationId;
      const saved = scrollPositionsRef.current.get(conversationId);
      el.scrollTop = saved ?? el.scrollHeight;
      nearBottomRef.current = saved === undefined || el.scrollHeight - el.scrollTop - el.clientHeight < 120;
      prevCountRef.current = displayMessages.length;
      return;
    }
    if (displayMessages.length > prevCountRef.current) {
      const last = displayMessages[displayMessages.length - 1];
      const lastIsOwn = last?.sender?.id === user?.id;
      if (nearBottomRef.current || lastIsOwn) {
        el.scrollTop = el.scrollHeight;
      }
    }
    prevCountRef.current = displayMessages.length;
  }, [conversationId, isLoading, messagesData, displayMessages, user?.id]);

  async function handleLoadOlder() {
    if (loadingOlder || !messagesData?.hasMore) return;
    const el = scrollRef.current;
    if (el) scrollAdjustRef.current = { prevHeight: el.scrollHeight, prevTop: el.scrollTop };
    try {
      await loadOlder();
    } catch (err) {
      scrollAdjustRef.current = null;
      setError(err instanceof Error ? err.message : t(locale, "errorGeneric"));
    }
  }

  if (!conversationId) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 bg-app px-6 text-center">
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-secondary text-secondary">
          <MessageSquare className="h-7 w-7" />
        </div>
        <h3 className="text-base font-semibold text-main">{t(locale, "emptyChatTitle")}</h3>
        <p className="max-w-xs text-sm text-secondary">{t(locale, "emptyChatBody")}</p>
        <p className="mt-3 max-w-md rounded-xl border border-app bg-secondary px-4 py-2 text-xs text-secondary">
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

  function buildTempMessage(convId: string, text: string, reply: ChatMessage | null, scheduledIso?: string): ChatMessage {
    const tempId = `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    return {
      id: tempId,
      seq: Number.MAX_SAFE_INTEGER,
      conversationId: convId,
      type: "TEXT",
      content: text,
      entities: [],
      poll: null,
      checklist: null,
      replyToId: reply?.id ?? null,
      forwardFromId: null,
      payload: null,
      createdAt: new Date().toISOString(),
      editedAt: null,
      deletedAt: null,
      sender: user
        ? { id: user.id, displayName: user.displayName, username: user.username, avatarFileId: user.avatarFileId ?? null }
        : null,
      attachments: [],
      reactions: [],
      replyPreview: reply
        ? { id: reply.id, senderName: reply.sender?.displayName ?? "", snippet: reply.content.slice(0, 140) }
        : null,
      state: "sent",
      scheduledFor: scheduledIso ?? null,
    };
  }

  async function deliverPending(entry: PendingMessage) {
    const convId = entry.message.conversationId;
    try {
      const res = await api.post<{ message: ChatMessage }>(`/api/conversations/${convId}/messages`, entry.payload);
      setPending((prev) => prev.filter((p) => p.tempId !== entry.tempId));
      queryClient.setQueryData<MessagesPage>(["messages", convId], (old) => {
        if (!old) return old;
        if (old.messages.some((m) => m.id === res.message.id)) return old;
        return { ...old, messages: [...old.messages, res.message] };
      });
      queryClient.invalidateQueries({ queryKey: ["messages", convId] });
      queryClient.invalidateQueries({ queryKey: ["conversations"] });
    } catch (err) {
      const message = err instanceof Error ? err.message : t(locale, "errorGeneric");
      setPending((prev) => prev.map((p) => (p.tempId === entry.tempId ? { ...p, failed: true, error: message } : p)));
      setError(message);
      // Roll the text back into the composer so nothing is lost.
      setDraftText((cur) => (cur.trim() ? cur : entry.content));
    }
  }

  function retryPending(entry: PendingMessage) {
    setError(null);
    setPending((prev) => prev.map((p) => (p.tempId === entry.tempId ? { ...p, failed: false, error: undefined } : p)));
    void deliverPending({ ...entry, failed: false });
  }

  function dismissPending(tempId: string) {
    setPending((prev) => prev.filter((p) => p.tempId !== tempId));
  }

  async function send() {
    if (!conversationId || !draftText.trim()) return;
    const text = draftText.trim();
    setError(null);
    if (draftTimerRef.current) {
      clearTimeout(draftTimerRef.current);
      draftTimerRef.current = null;
    }

    if (editing) {
      if (sending) return;
      setSending(true);
      try {
        await api.patch(`/api/messages/${editing.id}`, { content: text });
        setEditing(null);
        setDraftText("");
        saveDraft("");
        refreshMessages();
      } catch (err) {
        setError(err instanceof Error ? err.message : t(locale, "errorGeneric"));
      } finally {
        setSending(false);
      }
      return;
    }

    const reply = replyTo;
    const scheduledIso = scheduledFor ? new Date(scheduledFor).toISOString() : undefined;
    const temp = buildTempMessage(conversationId, text, reply, scheduledIso);
    const payload: Record<string, unknown> = {
      type: "TEXT",
      content: text,
      ...(reply ? { replyToId: reply.id } : {}),
      ...(scheduledIso ? { scheduledFor: scheduledIso } : {}),
    };
    const entry: PendingMessage = { tempId: temp.id, message: temp, payload, content: text };
    // Optimistic: clear the composer and show the message immediately.
    setDraftText("");
    setReplyTo(null);
    setScheduledFor("");
    saveDraft("");
    setPending((prev) => [...prev, entry]);
    void deliverPending(entry);
  }

  async function attach(file: File) {
    if (!conversationId) return;
    uploadAbortRef.current?.abort();
    const controller = new AbortController();
    uploadAbortRef.current = controller;
    setError(null);
    setUploadState({ file, progress: 0, status: "uploading" });
    try {
      const asset = await uploadFileWithProgress(file, {
        signal: controller.signal,
        onProgress: (percent) => {
          setUploadState((s) => (s && s.file === file ? { ...s, progress: percent } : s));
        },
      });
      if (controller.signal.aborted) return;
      setUploadState({ file, progress: 100, status: "sending" });
      await api.post(`/api/conversations/${conversationId}/messages`, {
        type: asset.mimeType.startsWith("image/") ? "IMAGE" : "DOCUMENT",
        content: "",
        attachmentIds: [asset.id],
        ...(replyTo ? { replyToId: replyTo.id } : {}),
      });
      setUploadState(null);
      setReplyTo(null);
      refreshMessages();
    } catch (err) {
      if ((err as Error).name === "AbortError") {
        setUploadState(null);
        return;
      }
      const message = err instanceof Error ? err.message : t(locale, "uploadFailed");
      setUploadState({ file, progress: 0, status: "failed", error: message });
      setError(message);
    } finally {
      if (uploadAbortRef.current === controller) uploadAbortRef.current = null;
    }
  }

  async function forwardTo(targetConversationId: string) {
    if (!forwardIds || forwardIds.length === 0) return;
    try {
      if (forwardIds.length === 1) {
        await api.post(`/api/messages/${forwardIds[0]}`, {
          action: "forward",
          targetConversationIds: [targetConversationId],
        });
      } else {
        await api.post("/api/messages/bulk", {
          action: "forward",
          messageIds: forwardIds,
          targetConversationIds: [targetConversationId],
        });
      }
      queryClient.invalidateQueries({ queryKey: ["conversations"] });
      if (targetConversationId === conversationId) refreshMessages();
      flash(t(locale, "forwarded"));
      setForwardIds(null);
      if (selecting) {
        setSelecting(false);
        setSelectedIds(new Set());
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t(locale, "errorGeneric"));
      setForwardIds(null);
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

  function toggleSelect(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function bulkDelete() {
    const ids = [...selectedIds];
    if (ids.length === 0) return;
    try {
      await api.post("/api/messages/bulk", { action: "delete", messageIds: ids });
      setSelecting(false);
      setSelectedIds(new Set());
      refreshMessages();
      flash(t(locale, "deletedMessage"));
    } catch (err) {
      setError(err instanceof Error ? err.message : t(locale, "errorGeneric"));
    }
  }

  function openAiForComposer() {
    const text = draftText.trim();
    setAiDialog({ text: text || undefined, preview: text || t(locale, "aiActions") });
    setAiResult(null);
    setAiError(null);
  }

  function openAiForMessage(message: ChatMessage) {
    setAiDialog({ messageId: message.id, preview: truncate(message.content || message.type, 90) });
    setAiResult(null);
    setAiError(null);
  }

  async function runAiAction(action: AiActionKey) {
    if (!conversationId || !aiDialog) return;
    setAiRunning(action);
    setAiError(null);
    setAiResult(null);
    try {
      const payload: Record<string, unknown> = { action };
      if (action === "summary_conversation") payload.conversationId = conversationId;
      else if (aiDialog.messageId) payload.messageId = aiDialog.messageId;
      else if (aiDialog.text) payload.text = aiDialog.text;
      if (action === "translate") payload.targetLanguage = locale === "en" ? "Persian" : "English";
      const res = await api.post<{ result: string; provider: string; model: string }>("/api/ai/actions", payload);
      setAiResult(res);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : t(locale, "errorGeneric"));
    } finally {
      setAiRunning(null);
    }
  }

  function replaceDraftWithAi() {
    if (!aiResult) return;
    const next = aiResult.result;
    setDraftText(next);
    setEditing(null);
    saveDraft(next);
    setAiDialog(null);
    setAiResult(null);
  }

  function appendAiToDraft() {
    if (!aiResult) return;
    setDraftText((prev) => {
      const next = prev.trim() ? `${prev}\n${aiResult.result}` : aiResult.result;
      saveDraft(next);
      return next;
    });
    setAiDialog(null);
    setAiResult(null);
  }

  const grouped = groupByDay(displayMessages, locale);
  const forwardTargets = (forwardData?.conversations ?? []).filter((c) => c.id !== conversationId);
  const aiActions: Array<{ key: AiActionKey; label: string; needsSource: boolean }> = [
    { key: "rewrite", label: t(locale, "rewrite"), needsSource: true },
    { key: "grammar", label: t(locale, "fixGrammar"), needsSource: true },
    { key: "translate", label: t(locale, "translate"), needsSource: true },
    { key: "summarize", label: t(locale, "summarize"), needsSource: true },
    { key: "smart_reply", label: t(locale, "smartReply"), needsSource: true },
    { key: "summary_conversation", label: t(locale, "summarizeChat"), needsSource: false },
  ];
  const aiHasSource = Boolean(aiDialog?.messageId || aiDialog?.text);

  return (
    <div className="flex h-full min-h-0 flex-col bg-app">
      {/* Header */}
      <header className="flex items-center gap-3 border-b border-app bg-app/95 px-4 py-2.5">
        <button type="button" onClick={onBack} className="md:hidden rounded-lg p-1.5 text-secondary hover:bg-tertiary" aria-label="Back">
          <ArrowLeft className="h-5 w-5 rtl:rotate-180" />
        </button>
        <div className={cn("flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-br text-sm font-semibold text-white", avatarGradient(conversationId))}>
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
          onClick={() => {
            if (selecting) setSelectedIds(new Set());
            setSelecting((v) => !v);
          }}
          className={cn(
            "rounded-lg p-2 text-secondary hover:bg-tertiary hover:text-accent",
            selecting && "bg-accent/10 text-accent"
          )}
          title={selecting ? t(locale, "cancelSelection") : t(locale, "selectMessages")}
          aria-label={selecting ? t(locale, "cancelSelection") : t(locale, "selectMessages")}
          aria-pressed={selecting}
        >
          <CheckSquare className="h-5 w-5" />
        </button>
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
      <div
        ref={scrollRef}
        className="nova-scroll flex-1 overflow-y-auto px-3 py-3 md:px-4"
        onScroll={() => {
          const el = scrollRef.current;
          if (!el || !conversationId) return;
          scrollPositionsRef.current.set(conversationId, el.scrollTop);
          nearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
        }}
      >
        {messagesData?.hasMore && !isLoading && (
          <div className="mb-2 flex justify-center">
            <button
              type="button"
              onClick={() => void handleLoadOlder()}
              disabled={loadingOlder}
              className="inline-flex items-center gap-1.5 rounded-full border border-app bg-secondary px-3 py-1 text-xs text-secondary hover:text-main disabled:opacity-50"
            >
              {loadingOlder ? <Loader2 className="h-3 w-3 animate-spin" /> : <Clock className="h-3 w-3" />}
              {t(locale, "loadOlder")}
            </button>
          </div>
        )}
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
            {items.map((m) => {
              const pendingEntry = pending.find((p) => p.tempId === m.id);
              return (
                <MessageBubble
                  key={m.id}
                  message={m}
                  isOwn={m.sender?.id === user?.id}
                  isChannel={conv?.type === "CHANNEL"}
                  selectable={selecting && !m.id.startsWith("tmp-")}
                  selected={selectedIds.has(m.id)}
                  onToggleSelect={() => toggleSelect(m.id)}
                  deliveryStatus={pendingEntry ? (pendingEntry.failed ? "failed" : "sending") : undefined}
                  onRetry={pendingEntry ? () => retryPending(pendingEntry) : undefined}
                  onDismissFailed={pendingEntry ? () => dismissPending(pendingEntry.tempId) : undefined}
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
                  onForward={() => setForwardIds([m.id])}
                  onReport={() => void reportMessage(m.id)}
                  onOpenImage={(attachment) => {
                    setZoom(1);
                    setLightbox(attachment);
                  }}
                  onAiAction={() => openAiForMessage(m)}
                />
              );
            })}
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

      {/* Upload progress */}
      {uploadState && (
        <div className="mx-4 mb-1 rounded-xl border border-app bg-secondary px-3 py-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="min-w-0 flex-1 truncate text-main">{uploadState.file.name}</span>
            {uploadState.status === "uploading" && (
              <button
                type="button"
                onClick={() => uploadAbortRef.current?.abort()}
                className="shrink-0 text-secondary hover:text-danger"
                aria-label={t(locale, "cancelUpload")}
              >
                {t(locale, "cancel")}
              </button>
            )}
            {uploadState.status === "failed" && (
              <span className="flex shrink-0 gap-2">
                <button type="button" onClick={() => void attach(uploadState.file)} className="font-medium text-accent">
                  {t(locale, "retryUpload")}
                </button>
                <button type="button" onClick={() => setUploadState(null)} className="text-secondary">
                  {t(locale, "dismiss")}
                </button>
              </span>
            )}
          </div>
          {uploadState.status !== "failed" && (
            <div
              className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-tertiary"
              role="progressbar"
              aria-label={uploadState.file.name}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={uploadState.progress}
            >
              <div className="h-full rounded-full bg-accent transition-[width] duration-150" style={{ width: `${uploadState.progress}%` }} />
            </div>
          )}
          {uploadState.status === "failed" && uploadState.error && <p className="mt-1 text-danger">{uploadState.error}</p>}
        </div>
      )}

      {/* Multi-select bulk actions */}
      {selecting && (
        <div
          role="region"
          aria-label={t(locale, "selectMessages")}
          className="mx-4 mb-1 flex items-center gap-2 rounded-xl border border-app bg-secondary px-3 py-2 text-xs"
        >
          <span className="flex-1 text-secondary">
            {selectedIds.size} {t(locale, "selected")}
          </span>
          <button
            type="button"
            disabled={selectedIds.size === 0}
            onClick={() => setForwardIds([...selectedIds])}
            className="rounded-lg px-2 py-1 font-medium text-accent hover:bg-tertiary disabled:opacity-40"
          >
            {t(locale, "forward")}
          </button>
          <button
            type="button"
            disabled={selectedIds.size === 0}
            onClick={() => void bulkDelete()}
            className="rounded-lg px-2 py-1 font-medium text-danger hover:bg-tertiary disabled:opacity-40"
          >
            {t(locale, "delete")}
          </button>
          <button
            type="button"
            onClick={() => {
              setSelecting(false);
              setSelectedIds(new Set());
            }}
            className="rounded-lg px-2 py-1 text-secondary hover:bg-tertiary"
          >
            {t(locale, "cancel")}
          </button>
        </div>
      )}

      {/* Reply / edit preview */}
      {(replyTo || editing) && (
        <div className="mx-4 mb-1 flex items-center gap-2 rounded-xl border border-app bg-secondary px-3 py-2 text-sm">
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
        <div className="border-t border-app px-3 py-2.5 md:px-4">
          <div className="flex items-end gap-2">
            <label className="cursor-pointer rounded-full p-2 text-secondary hover:bg-tertiary" title={t(locale, "attachFile")}>
              <Paperclip className="h-5 w-5" />
              <input
                type="file"
                className="hidden"
                aria-label={t(locale, "attachFile")}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void attach(f);
                  e.target.value = "";
                }}
              />
            </label>
            <button
              type="button"
              onClick={() => setStructuredKind("POLL")}
              className="rounded-full p-2 text-secondary hover:bg-tertiary"
              title={t(locale, "createPoll")}
              aria-label={t(locale, "createPoll")}
              data-testid="open-poll-composer"
            >
              <BarChart3 className="h-5 w-5" />
            </button>
            <button
              type="button"
              onClick={() => setStructuredKind("CHECKLIST")}
              className="rounded-full p-2 text-secondary hover:bg-tertiary"
              title={t(locale, "createChecklist")}
              aria-label={t(locale, "createChecklist")}
              data-testid="open-checklist-composer"
            >
              <ListChecks className="h-5 w-5" />
            </button>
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
              className="max-h-40 min-h-[42px] flex-1 resize-none rounded-2xl border border-app bg-tertiary px-4 py-2.5 text-sm text-main outline-none focus:ring-2 focus:ring-accent/30"
            />
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={openAiForComposer}
                className="rounded-full p-2 text-secondary hover:bg-tertiary hover:text-accent"
                title={t(locale, "aiActions")}
                aria-label={t(locale, "aiActions")}
              >
                <Sparkles className="h-5 w-5" />
              </button>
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
                className="hidden w-36 rounded-lg bg-tertiary px-2 py-1.5 text-xs text-secondary outline-none sm:block"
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

      {/* Structured message composer (poll / quiz / checklist) */}
      <Modal
        open={structuredKind !== null}
        onClose={() => setStructuredKind(null)}
        label={
          structuredKind === "QUIZ"
            ? t(locale, "createQuiz")
            : structuredKind === "CHECKLIST"
              ? t(locale, "createChecklist")
              : t(locale, "createPoll")
        }
      >
        {structuredKind && conversationId && (
          <StructuredComposer
            conversationId={conversationId}
            initialKind={structuredKind}
            onClose={() => setStructuredKind(null)}
            onSent={(message) => {
              queryClient.setQueryData<MessagesPage>(["messages", conversationId], (old) => {
                if (!old) return { messages: [message], hasMore: false };
                if (old.messages.some((m) => m.id === message.id)) return old;
                return { ...old, messages: [...old.messages, message] };
              });
              setStructuredKind(null);
              refreshMessages();
            }}
          />
        )}
      </Modal>

      {/* Forward picker */}
      <Modal
        open={Boolean(forwardIds && forwardIds.length > 0)}
        onClose={() => setForwardIds(null)}
        label={t(locale, "forward")}
      >
        <div className="p-4">
          <div className="mb-3 flex items-center gap-2">
            <Forward className="h-4 w-4 text-accent" />
            <h3 className="flex-1 text-sm font-semibold text-main">{t(locale, "forward")}</h3>
            <button type="button" onClick={() => setForwardIds(null)} aria-label={t(locale, "cancel")}>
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
      </Modal>

      {/* Media lightbox */}
      <Modal
        open={Boolean(lightbox)}
        onClose={() => {
          setLightbox(null);
          setZoom(1);
        }}
        label={t(locale, "imagePreview")}
        panelClassName="max-w-4xl p-3"
      >
        {lightbox && (
          <div>
            <div className="mb-2 flex items-center justify-between gap-2">
              <p className="min-w-0 flex-1 truncate text-sm font-medium text-main">{lightbox.name}</p>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
                  className="rounded-lg p-1.5 text-secondary hover:bg-tertiary"
                  title={t(locale, "zoomOut")}
                  aria-label={t(locale, "zoomOut")}
                >
                  <ZoomOut className="h-4 w-4" />
                </button>
                <span className="w-12 text-center text-xs text-secondary">{Math.round(zoom * 100)}%</span>
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.min(4, Number((z + 0.25).toFixed(2))))}
                  className="rounded-lg p-1.5 text-secondary hover:bg-tertiary"
                  title={t(locale, "zoomIn")}
                  aria-label={t(locale, "zoomIn")}
                >
                  <ZoomIn className="h-4 w-4" />
                </button>
                <a
                  href={fileUrl(lightbox.fileId)}
                  download={lightbox.name}
                  className="rounded-lg p-1.5 text-secondary hover:bg-tertiary"
                  title={t(locale, "download")}
                  aria-label={t(locale, "download")}
                >
                  <Download className="h-4 w-4" />
                </a>
                <button
                  type="button"
                  onClick={() => {
                    setLightbox(null);
                    setZoom(1);
                  }}
                  className="rounded-lg p-1.5 text-secondary hover:bg-tertiary"
                  aria-label="Close"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="flex max-h-[75vh] items-center justify-center overflow-auto rounded-xl bg-tertiary/50 p-2">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={fileUrl(lightbox.fileId, true)}
                alt=""
                style={{ transform: `scale(${zoom})`, transformOrigin: "center" }}
                className="max-h-[70vh] max-w-full rounded-lg object-contain transition-transform duration-150"
              />
            </div>
          </div>
        )}
      </Modal>

      {/* Contextual AI actions with explicit-insert preview */}
      <Modal
        open={Boolean(aiDialog)}
        onClose={() => {
          setAiDialog(null);
          setAiResult(null);
          setAiError(null);
        }}
        label={t(locale, "aiActions")}
        panelClassName="max-w-lg p-4"
      >
        <div className="mb-3 flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-accent" />
          <h3 className="flex-1 text-sm font-semibold text-main">{t(locale, "aiActions")}</h3>
          <button
            type="button"
            onClick={() => {
              setAiDialog(null);
              setAiResult(null);
              setAiError(null);
            }}
            className="rounded-lg p-1 text-secondary hover:bg-tertiary"
            aria-label={t(locale, "cancel")}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {aiDialog && (
          <div className="mb-3 rounded-xl border border-app bg-secondary px-3 py-2">
            <p className="text-[11px] font-medium uppercase tracking-wide text-secondary">
              {aiDialog.messageId ? t(locale, "messagesLabel") : t(locale, "draft")}
            </p>
            <p className="mt-0.5 line-clamp-3 text-xs text-main">{aiDialog.preview}</p>
          </div>
        )}

        <div className="grid grid-cols-2 gap-1.5">
          {aiActions.map((a) => {
            const disabled = (a.needsSource && !aiHasSource) || Boolean(aiRunning);
            return (
              <button
                key={a.key}
                type="button"
                disabled={disabled}
                onClick={() => void runAiAction(a.key)}
                className="flex items-center gap-2 rounded-xl border border-app px-3 py-2 text-start text-xs text-main hover:bg-tertiary disabled:cursor-not-allowed disabled:opacity-40"
              >
                {aiRunning === a.key ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
                ) : a.key === "translate" ? (
                  <Languages className="h-3.5 w-3.5 text-accent" />
                ) : a.key === "summary_conversation" || a.key === "summarize" ? (
                  <FileText className="h-3.5 w-3.5 text-accent" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5 text-accent" />
                )}
                {a.label}
              </button>
            );
          })}
        </div>

        {aiError && (
          <p role="alert" className="mt-3 rounded-xl bg-danger/10 px-3 py-2 text-xs text-danger">
            {aiError}
          </p>
        )}

        {aiResult && (
          <div className="mt-3">
            <div className="mb-1 flex items-center justify-between gap-2 text-[11px] text-secondary">
              <span>{aiResult.provider} · {aiResult.model}</span>
              <button
                type="button"
                onClick={() => navigator.clipboard?.writeText(aiResult.result).catch(() => {})}
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-tertiary hover:text-main"
              >
                <Copy className="h-3 w-3" /> {t(locale, "copyResult")}
              </button>
            </div>
            <pre className="nova-scroll max-h-56 overflow-auto whitespace-pre-wrap rounded-xl border border-app bg-secondary p-3 text-xs leading-relaxed text-main">
              {aiResult.result}
            </pre>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={replaceDraftWithAi}
                className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-white hover:opacity-90"
              >
                <Check className="h-3.5 w-3.5" /> {t(locale, "replaceDraft")}
              </button>
              <button
                type="button"
                onClick={appendAiToDraft}
                className="inline-flex items-center gap-1.5 rounded-lg border border-app px-3 py-1.5 text-xs font-medium text-main hover:bg-tertiary"
              >
                <RotateCcw className="h-3.5 w-3.5" /> {t(locale, "appendDraft")}
              </button>
              <span className="text-[11px] text-secondary">{t(locale, "aiConsentNote")}</span>
            </div>
          </div>
        )}
      </Modal>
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
        <div className="absolute bottom-12 end-0 z-10 grid grid-cols-4 gap-1 rounded-xl border border-app bg-app p-2 shadow-lg">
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
