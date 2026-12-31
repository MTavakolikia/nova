"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft, Paperclip, Send, Smile, Bot, Radio, Users, Bookmark, X, Loader2, Clock, Pin,
  MessageSquare, Forward, Sparkles, Download, ZoomIn, ZoomOut,
  Copy, Check, RotateCcw, FileText, Languages, BarChart3, ListChecks, CalendarClock,
  MoreHorizontal, BellOff, Search as SearchIcon, Type, ChevronRight,
} from "lucide-react";
import { api, fileUrl } from "@/lib/api";
import { Modal, BottomSheet } from "@/components/ui/modal";
import { IconButton } from "@/components/ui/primitives";
import { ScheduleMessageModal } from "@/features/scheduled-messages/schedule-message-modal";
import { ScheduledMessagesSheet } from "@/features/scheduled-messages/scheduled-messages-sheet";
import { formatScheduleSummary } from "@/features/scheduled-messages/schedule-utils";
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


/** Build an optimistic local message bubble; kept outside the component so render stays pure. */
function buildTempMessage(
  convId: string,
  text: string,
  reply: ChatMessage | null,
  sender: ChatMessage["sender"],
  options: { scheduledIso?: string; silent?: boolean } = {}
): ChatMessage {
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
    sender,
    attachments: [],
    reactions: [],
    replyPreview: reply
      ? { id: reply.id, senderName: reply.sender?.displayName ?? "", snippet: reply.content.slice(0, 140) }
      : null,
    state: "sent",
    scheduledFor: options.scheduledIso ?? null,
    silent: options.silent || undefined,
  };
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
  const [silent, setSilent] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [scheduledListOpen, setScheduledListOpen] = useState(false);
  const [composerMoreOpen, setComposerMoreOpen] = useState(false);
  const [formatHelpOpen, setFormatHelpOpen] = useState(false);
  const [inChatSearchOpen, setInChatSearchOpen] = useState(false);
  const [inChatQuery, setInChatQuery] = useState("");
  const [inChatResults, setInChatResults] = useState<Array<{ id: string; snippet: string; sender: { displayName: string } | null; createdAt: string }>>([]);
  const [inChatSearching, setInChatSearching] = useState(false);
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
  const fileInputRef = useRef<HTMLInputElement>(null);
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
    setSilent(false);
    setScheduleOpen(false);
    setComposerMoreOpen(false);
    setInChatSearchOpen(false);
    setInChatQuery("");
    setInChatResults([]);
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

  // In-conversation search (uses the existing global search endpoint scoped to this conversation).
  useEffect(() => {
    if (!inChatSearchOpen || !conversationId) return;
    const q = inChatQuery.trim();
    if (q.length < 2) {
      setInChatResults([]);
      setInChatSearching(false);
      return;
    }
    let cancelled = false;
    setInChatSearching(true);
    const timer = window.setTimeout(() => {
      api
        .get<{ messages: Array<{ id: string; snippet: string; sender: { displayName: string } | null; createdAt: string }> }>(
          `/api/search?q=${encodeURIComponent(q)}&conversationId=${conversationId}`
        )
        .then((res) => {
          if (!cancelled) setInChatResults(res.messages ?? []);
        })
        .catch(() => {
          if (!cancelled) setInChatResults([]);
        })
        .finally(() => {
          if (!cancelled) setInChatSearching(false);
        });
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [inChatQuery, inChatSearchOpen, conversationId]);

  function jumpToMessage(messageId: string) {
    const el = document.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(messageId)}"]`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    } else {
      flash("That message isn't loaded in the current history window.");
    }
    setInChatSearchOpen(false);
    setInChatQuery("");
    setInChatResults([]);
  }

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

  async function send(options?: { scheduledIso?: string; fromModal?: boolean }) {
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
    let scheduledIso: string | undefined;
    if (options?.scheduledIso) {
      scheduledIso = options.scheduledIso;
    } else if (scheduledFor) {
      const parsed = new Date(scheduledFor);
      if (Number.isNaN(parsed.getTime())) {
        setError("Choose a valid schedule date and time.");
        return;
      }
      scheduledIso = parsed.toISOString();
    }
    const silentNow = silent;
    const temp = buildTempMessage(
      conversationId,
      text,
      reply,
      user
        ? { id: user.id, displayName: user.displayName, username: user.username, avatarFileId: user.avatarFileId ?? null }
        : null,
      { scheduledIso, silent: silentNow }
    );
    const payload: Record<string, unknown> = {
      type: "TEXT",
      content: text,
      ...(reply ? { replyToId: reply.id } : {}),
      ...(scheduledIso ? { scheduledFor: scheduledIso } : {}),
      ...(silentNow ? { silent: true } : {}),
    };
    const entry: PendingMessage = { tempId: temp.id, message: temp, payload, content: text };
    // Optimistic: clear the composer and show the message immediately.
    setDraftText("");
    setReplyTo(null);
    setScheduledFor("");
    setSilent(false);
    saveDraft("");
    setPending((prev) => [...prev, entry]);
    if (scheduledIso && options?.fromModal) {
      setScheduleOpen(false);
      flash(`Message scheduled for ${formatScheduleSummary(new Date(scheduledIso), locale)}`);
    }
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
      {/* Header: avatar, name, status, search, AI, conversation menu */}
      <header className="relative flex items-center gap-2 border-b border-app bg-app/95 px-2 py-2 pt-[max(0.5rem,env(safe-area-inset-top))] md:gap-3 md:px-4">
        <button
          type="button"
          onClick={onBack}
          className="rounded-full p-2 text-secondary transition-colors hover:bg-tertiary hover:text-main md:hidden"
          aria-label="Back"
        >
          <ArrowLeft className="h-5 w-5 rtl:rotate-180" />
        </button>
        <div className="relative shrink-0">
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
          {conv?.type === "PRIVATE" && otherMember && (
            <span
              className={cn(
                "absolute -bottom-0.5 -end-0.5 h-3 w-3 rounded-full border-2 border-app",
                isOnline ? "bg-emerald-500" : "bg-tertiary"
              )}
              aria-hidden="true"
            />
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
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={() => {
              setInChatSearchOpen((v) => !v);
              setInChatQuery("");
              setInChatResults([]);
            }}
            className={cn(
              "rounded-full p-2 text-secondary transition-colors hover:bg-tertiary hover:text-main",
              inChatSearchOpen && "bg-accent/10 text-accent"
            )}
            title="Search in conversation"
            aria-label="Search conversation"
            aria-pressed={inChatSearchOpen}
          >
            <SearchIcon className="h-5 w-5" />
          </button>
          <button
            type="button"
            onClick={onOpenAi}
            className="rounded-full p-2 text-secondary transition-colors hover:bg-tertiary hover:text-accent"
            title={t(locale, "aiAssistant")}
            aria-label={t(locale, "aiAssistant")}
          >
            <Bot className="h-5 w-5" />
          </button>
          {conv && me && (
            <ConversationMenu
              detail={detail}
              onLeave={onLeft}
              onSelectMessages={() => {
                if (selecting) setSelectedIds(new Set());
                setSelecting((v) => !v);
              }}
              selecting={selecting}
              onOpenScheduled={() => setScheduledListOpen(true)}
            />
          )}
        </div>
      </header>

      {inChatSearchOpen && (
        <div className="relative border-b border-app bg-app px-3 py-2 md:px-4">
          <div className="relative">
            <SearchIcon className="pointer-events-none absolute inset-y-0 start-3 my-auto h-4 w-4 text-secondary" aria-hidden="true" />
            <input
              type="search"
              value={inChatQuery}
              onChange={(e) => setInChatQuery(e.target.value)}
              placeholder="Search in conversation"
              aria-label="Search in conversation"
              autoFocus
              className="nova-input min-h-[2.5rem] ps-9 pe-9"
            />
            <button
              type="button"
              onClick={() => {
                setInChatSearchOpen(false);
                setInChatQuery("");
                setInChatResults([]);
              }}
              className="absolute inset-y-0 end-2 my-auto rounded-full p-1.5 text-secondary hover:bg-tertiary hover:text-main"
              aria-label="Close search"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          {inChatQuery.trim().length >= 2 && (
            <div className="mt-2 max-h-56 overflow-y-auto rounded-xl border border-app bg-app shadow-lg">
              {inChatSearching ? (
                <p className="px-3 py-2 text-xs text-secondary">Searching…</p>
              ) : inChatResults.length === 0 ? (
                <p className="px-3 py-2 text-xs text-secondary">No messages match in this conversation.</p>
              ) : (
                inChatResults.map((hit) => (
                  <button
                    key={hit.id}
                    type="button"
                    onClick={() => jumpToMessage(hit.id)}
                    className="flex w-full items-start gap-2 border-b border-app px-3 py-2 text-start last:border-b-0 hover:bg-secondary"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-medium text-main">
                        {hit.sender?.displayName ?? "Nova"} · {new Date(hit.createdAt).toLocaleString()}
                      </p>
                      <p className="truncate text-xs text-secondary">{hit.snippet}</p>
                    </div>
                    <ChevronRight className="mt-0.5 h-3.5 w-3.5 shrink-0 text-secondary rtl:rotate-180" aria-hidden="true" />
                  </button>
                ))
              )}
            </div>
          )}
        </div>
      )}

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
        <div className="mx-3 mb-1 flex items-center gap-2 rounded-xl border border-app bg-secondary px-3 py-2 text-sm md:mx-4">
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
            className="rounded-full p-1.5 text-secondary hover:bg-tertiary hover:text-main"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Composer */}
      {canPost ? (
        <div className="group/composer border-t border-app bg-app px-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] pt-2 md:px-4">
          {/* Active schedule / silent chips */}
          {!editing && (scheduledFor || silent) && (
            <div className="mb-2 flex flex-wrap items-center gap-1.5">
              {scheduledFor && (
                <span className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-accent/30 bg-accent/10 px-2.5 py-1 text-[11px] font-medium text-accent">
                  <CalendarClock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">
                    Scheduled ·{" "}
                    {Number.isNaN(new Date(scheduledFor).getTime())
                      ? scheduledFor
                      : formatScheduleSummary(new Date(scheduledFor), locale)}
                  </span>
                  <button
                    type="button"
                    onClick={() => setScheduledFor("")}
                    aria-label="Clear schedule"
                    className="rounded-full p-0.5 hover:bg-accent/15"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              )}
              {silent && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-app bg-secondary px-2.5 py-1 text-[11px] font-medium text-secondary">
                  <BellOff className="h-3.5 w-3.5" aria-hidden="true" /> Silent
                  <button
                    type="button"
                    onClick={() => setSilent(false)}
                    aria-label="Turn off silent send"
                    className="rounded-full p-0.5 hover:bg-tertiary"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              )}
            </div>
          )}

          {/* Desktop compact contextual toolbar: revealed on hover or keyboard focus,
              still reachable by keyboard/screen readers even when visually quiet. */}
          {!editing && (
            <div
              className="mb-1.5 hidden flex-wrap items-center gap-1 opacity-0 transition-opacity duration-150 group-hover/composer:opacity-100 group-focus-within/composer:opacity-100 lg:flex"
              aria-label="Message options"
              role="toolbar"
            >
              <button
                type="button"
                onClick={() => setScheduleOpen(true)}
                disabled={!draftText.trim()}
                className="inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium text-secondary transition-colors hover:bg-tertiary hover:text-accent disabled:opacity-40"
                aria-label="Schedule message"
                title="Schedule message"
              >
                <CalendarClock className="h-4 w-4" aria-hidden="true" /> Schedule
              </button>
              <input
                type="datetime-local"
                value={scheduledFor}
                onChange={(e) => setScheduledFor(e.target.value)}
                title={t(locale, "scheduled")}
                aria-label={t(locale, "scheduled")}
                className="h-8 w-[9.25rem] rounded-lg border border-app bg-tertiary px-2 text-[11px] text-secondary outline-none focus:border-accent"
              />
              <button
                type="button"
                onClick={() => setSilent((v) => !v)}
                aria-pressed={silent}
                className={cn(
                  "inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-colors",
                  silent ? "bg-accent/10 text-accent" : "text-secondary hover:bg-tertiary hover:text-main"
                )}
                aria-label="Send silently"
                title="Send silently"
              >
                <BellOff className="h-4 w-4" aria-hidden="true" /> Silent
              </button>
              <button
                type="button"
                onClick={() => setStructuredKind("POLL")}
                className="rounded-full p-1.5 text-secondary transition-colors hover:bg-tertiary hover:text-accent"
                title={t(locale, "createPoll")}
                aria-label={t(locale, "createPoll")}
                data-testid="open-poll-composer"
              >
                <BarChart3 className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => setStructuredKind("CHECKLIST")}
                className="rounded-full p-1.5 text-secondary transition-colors hover:bg-tertiary hover:text-accent"
                title={t(locale, "createChecklist")}
                aria-label={t(locale, "createChecklist")}
                data-testid="open-checklist-composer"
              >
                <ListChecks className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => setFormatHelpOpen(true)}
                className="rounded-full p-1.5 text-secondary transition-colors hover:bg-tertiary hover:text-accent"
                title="Formatting help"
                aria-label="Formatting help"
              >
                <Type className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => setScheduledListOpen(true)}
                className="inline-flex h-8 items-center gap-1.5 rounded-full px-2 text-xs font-medium text-secondary transition-colors hover:bg-tertiary hover:text-accent"
                title="Manage pending messages"
                aria-label="Manage pending messages"
              >
                <Clock className="h-4 w-4" aria-hidden="true" /> Scheduled
              </button>
              <button
                type="button"
                onClick={openAiForComposer}
                className="rounded-full p-1.5 text-secondary transition-colors hover:bg-tertiary hover:text-accent"
                title={t(locale, "aiActions")}
                aria-label={t(locale, "aiActions")}
              >
                <Sparkles className="h-4 w-4" />
              </button>
            </div>
          )}

          {/* Primary controls only: attachment, input, emoji, send (+ contextual More on touch) */}
          <div className="flex items-end gap-1.5 md:gap-2">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-secondary transition-colors hover:bg-tertiary hover:text-main focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
              title={t(locale, "attachFile")}
              aria-label={t(locale, "attachFile")}
            >
              <Paperclip className="h-5 w-5" aria-hidden="true" />
            </button>
            <input
              ref={fileInputRef}
              type="file"
              className="hidden"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void attach(f);
                e.target.value = "";
              }}
            />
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
              className="max-h-40 min-h-[2.75rem] flex-1 resize-none rounded-2xl border border-app bg-tertiary px-4 py-2.5 text-base text-main outline-none focus:ring-2 focus:ring-accent/30 md:text-sm"
            />
            <div className="flex items-center gap-0.5">
              <EmojiBar
                onPick={(emoji) => {
                  setDraftText((v) => v + emoji);
                  typingSender.sendTyping();
                }}
              />
              {!editing && (
                <button
                  type="button"
                  onClick={() => setComposerMoreOpen(true)}
                  className="flex h-10 w-10 items-center justify-center rounded-full text-secondary transition-colors hover:bg-tertiary hover:text-main lg:hidden"
                  aria-label="More message options"
                  title="More message options"
                  aria-haspopup="dialog"
                >
                  <MoreHorizontal className="h-5 w-5" />
                </button>
              )}
              <button
                type="button"
                onClick={() => void send()}
                disabled={sending || !draftText.trim()}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-accent text-white transition-opacity hover:opacity-90 disabled:opacity-40"
                aria-label={t(locale, "send")}
                title={scheduledFor ? "Schedule send" : t(locale, "send")}
              >
                {sending ? <Loader2 className="h-5 w-5 animate-spin" /> : scheduledFor ? <Clock className="h-5 w-5" /> : <Send className="h-5 w-5 rtl:-scale-x-100" />}
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="border-t border-app px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] text-center text-sm text-secondary">
          Broadcast-only channel
        </div>
      )}

      {/* Scheduling modal */}
      <ScheduleMessageModal
        open={scheduleOpen}
        onClose={() => setScheduleOpen(false)}
        onConfirm={(iso) => {
          void send({ scheduledIso: iso, fromModal: true });
        }}
        content={draftText}
        conversationTitle={conv?.title ?? otherMember?.user.displayName ?? "Conversation"}
        senderName={user?.displayName ?? "You"}
        senderId={user?.id}
        initialDate={scheduledFor && !Number.isNaN(new Date(scheduledFor).getTime()) ? new Date(scheduledFor) : null}
      />

      {/* Scheduled message management */}
      <ScheduledMessagesSheet open={scheduledListOpen} onClose={() => setScheduledListOpen(false)} />

      {/* Composer contextual actions (bottom sheet on touch / small screens) */}
      <BottomSheet open={composerMoreOpen} onClose={() => setComposerMoreOpen(false)} title="Message options">
        <div className="space-y-1">
          <button
            type="button"
            disabled={!draftText.trim()}
            onClick={() => {
              setComposerMoreOpen(false);
              setScheduleOpen(true);
            }}
            className="nova-list-row w-full justify-start border border-app bg-secondary/50 text-start disabled:opacity-40"
          >
            <CalendarClock className="h-5 w-5 shrink-0 text-accent" aria-hidden="true" />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium text-main">Schedule message</span>
              <span className="block truncate text-xs text-secondary">
                {draftText.trim() ? "Pick a date and time to send it later" : "Type a message first"}
              </span>
            </span>
            <ChevronRight className="h-4 w-4 shrink-0 text-secondary rtl:rotate-180" aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-pressed={silent}
            onClick={() => {
              setSilent((v) => !v);
              setComposerMoreOpen(false);
            }}
            className="nova-list-row w-full justify-start border border-app bg-secondary/50 text-start"
          >
            <BellOff className="h-5 w-5 shrink-0 text-secondary" aria-hidden="true" />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium text-main">Send silently</span>
              <span className="block text-xs text-secondary">Deliver without notifications</span>
            </span>
            {silent && <Check className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />}
          </button>
          <button
            type="button"
            onClick={() => {
              setComposerMoreOpen(false);
              setStructuredKind("POLL");
            }}
            className="nova-list-row w-full justify-start border border-app bg-secondary/50 text-start"
            aria-label={t(locale, "createPoll")}
          >
            <BarChart3 className="h-5 w-5 shrink-0 text-accent" aria-hidden="true" />
            <span className="text-sm font-medium text-main">{t(locale, "createPoll")}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setComposerMoreOpen(false);
              setStructuredKind("CHECKLIST");
            }}
            className="nova-list-row w-full justify-start border border-app bg-secondary/50 text-start"
            aria-label={t(locale, "createChecklist")}
          >
            <ListChecks className="h-5 w-5 shrink-0 text-accent" aria-hidden="true" />
            <span className="text-sm font-medium text-main">{t(locale, "createChecklist")}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setComposerMoreOpen(false);
              setFormatHelpOpen(true);
            }}
            className="nova-list-row w-full justify-start border border-app bg-secondary/50 text-start"
          >
            <Type className="h-5 w-5 shrink-0 text-secondary" aria-hidden="true" />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium text-main">Formatting</span>
              <span className="block text-xs text-secondary">Bold, italic, code, links and more</span>
            </span>
          </button>
          <button
            type="button"
            onClick={() => {
              setComposerMoreOpen(false);
              setScheduledListOpen(true);
            }}
            className="nova-list-row w-full justify-start border border-app bg-secondary/50 text-start"
          >
            <Clock className="h-5 w-5 shrink-0 text-secondary" aria-hidden="true" />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium text-main">Scheduled messages</span>
              <span className="block text-xs text-secondary">View, edit or send pending messages now</span>
            </span>
          </button>
          <button
            type="button"
            onClick={() => {
              setComposerMoreOpen(false);
              openAiForComposer();
            }}
            className="nova-list-row w-full justify-start border border-app bg-secondary/50 text-start"
          >
            <Sparkles className="h-5 w-5 shrink-0 text-accent" aria-hidden="true" />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium text-main">{t(locale, "aiActions")}</span>
              <span className="block text-xs text-secondary">Rewrite, translate or summarize your draft</span>
            </span>
          </button>
        </div>
      </BottomSheet>

      {/* Formatting help */}
      <Modal
        open={formatHelpOpen}
        onClose={() => setFormatHelpOpen(false)}
        label="Formatting help"
        panelClassName="max-w-md p-5"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-main">Formatting</h2>
            <p className="mt-0.5 text-xs text-secondary">
              Type these markers in your message. Nova renders them safely and never runs raw HTML.
            </p>
          </div>
          <IconButton label="Close" tooltip="Close" size="sm" variant="ghost" onClick={() => setFormatHelpOpen(false)}>
            <X className="h-4 w-4" />
          </IconButton>
        </div>
        <dl className="mt-4 space-y-2 text-sm">
          {[
            ["Bold", "**text**"],
            ["Italic", "*text*"],
            ["Underline", "__text__"],
            ["Strikethrough", "~~text~~"],
            ["Spoiler", "||text||"],
            ["Inline code", "`code`"],
            ["Code block", "```lang … ```"],
            ["Link", "[label](https://example.com)"],
          ].map(([name, syntax]) => (
            <div key={name} className="flex items-center justify-between gap-3 rounded-lg border border-app bg-secondary/50 px-3 py-1.5">
              <dt className="text-xs font-medium text-main">{name}</dt>
              <dd>
                <code className="rounded bg-tertiary px-1.5 py-0.5 text-[11px] text-secondary">{syntax}</code>
              </dd>
            </div>
          ))}
        </dl>
      </Modal>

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
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex h-10 w-10 items-center justify-center rounded-full text-secondary transition-colors hover:bg-tertiary hover:text-main"
        aria-label="Emoji"
        title="Emoji"
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <Smile className="h-5 w-5" aria-hidden="true" />
      </button>
      {open && (
        <div
          role="menu"
          aria-label="Emoji picker"
          className="nova-menu-panel absolute bottom-12 end-0 z-20 grid grid-cols-4 gap-1 p-2"
        >
          {EMOJIS.map((e) => (
            <button
              key={e}
              type="button"
              role="menuitem"
              aria-label={`Insert ${e}`}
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
