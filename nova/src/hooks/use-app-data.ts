"use client";

import { useMutation, useQuery, useQueryClient, UseQueryResult } from "@tanstack/react-query";
import { api, uploadWithProgress } from "@/lib/api";
import { useCallback, useEffect, useRef, useState } from "react";
import { getWs } from "@/hooks/use-ws";
import { useWsEvents } from "@/hooks/use-ws";
import type { MessageEntity } from "@/shared/text/rich-text";

// ---------------------------------------------------------------------------
// Types (mirror the serialized API payloads)
// ---------------------------------------------------------------------------

export interface ChatFolder {
  id: string;
  name: string;
  emoji: string;
  orderIdx: number;
}

export interface ChatSummary {
  id: string;
  type: "PRIVATE" | "GROUP" | "CHANNEL" | "SAVED";
  title: string | null;
  avatarFileId: string | null;
  peer: { id: string; displayName: string; username: string; avatarFileId: string | null; statusText: string } | null;
  description: string;
  role: string;
  muted: boolean;
  archived: boolean;
  pinned: boolean;
  folderId?: string | null;
  memberCount: number;
  unreadCount: number;
  lastReadSeq: number;
  lastMessageAt: string | null;
  lastMessage: { id: string; snippet: string; senderName: string | null } | null;
  pinnedMessage: { id: string; snippet: string } | null;
}

export type ChatAttachment = {
  id: string;
  fileId: string;
  kind: string;
  name: string;
  size: number;
  mimeType: string;
  width: number | null;
  height: number | null;
  duration: number | null;
};

export interface ChatPollOption {
  id: string;
  text: string;
  orderIdx: number;
  votes: number;
  isCorrect?: boolean;
}

export interface ChatPoll {
  id: string;
  kind: "POLL" | "QUIZ";
  question: string;
  anonymous: boolean;
  allowMultiple: boolean;
  closed: boolean;
  closedAt: string | null;
  totalVotes: number;
  myVotes: string[];
  options: ChatPollOption[];
}

export interface ChatChecklistItem {
  id: string;
  text: string;
  orderIdx: number;
  done: boolean;
  doneById: string | null;
  doneAt: string | null;
}

export interface ChatChecklist {
  id: string;
  title: string;
  items: ChatChecklistItem[];
}

export interface ChatMessage {
  id: string;
  seq: number;
  conversationId: string;
  type: string;
  content: string;
  entities: MessageEntity[];
  poll: ChatPoll | null;
  checklist: ChatChecklist | null;
  replyToId: string | null;
  forwardFromId: string | null;
  payload: unknown;
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
  sender: { id: string; displayName: string; username: string; avatarFileId: string | null } | null;
  attachments: ChatAttachment[];
  reactions: Array<{ emoji: string; count: number; userIds: string[] }>;
  replyPreview: { id: string; senderName: string; snippet: string } | null;
  state: "sent" | "delivered" | "read" | "failed";
  pinned?: boolean;
  scheduledFor?: string | null;
  silent?: boolean;
}

export interface ConversationDetail {
  conversation: {
    id: string;
    type: string;
    title: string | null;
    description: string;
    avatarFileId: string | null;
    settings: { slowModeSeconds?: number };
  };
  me: { role: string; muted: boolean; archived: boolean; pinned: boolean; folderId?: string | null; lastReadSeq: number };
  members: Array<{ id: string; role: string; joinedAt: string; user: { id: string; displayName: string; username: string; avatarFileId: string | null; statusText: string } }>;
}

// ---------------------------------------------------------------------------
// Hooks
// ---------------------------------------------------------------------------

export function useConversations(filter: string): UseQueryResult<{ conversations: ChatSummary[] }> {
  return useQuery({
    queryKey: ["conversations", filter],
    queryFn: () => api.get(`/api/conversations?filter=${filter}`),
    refetchInterval: 30000,
  });
}

export function useFolders() {
  return useQuery({
    queryKey: ["folders"],
    queryFn: () => api.get<{ folders: ChatFolder[] }>("/api/folders"),
  });
}

export function useCreateFolder() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { name: string; emoji?: string }) =>
      api.post<{ folder: ChatFolder }>("/api/folders", input),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["folders"] });
    },
  });
}

export function useDeleteFolder() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete<{ ok: boolean }>(`/api/folders/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["folders"] });
      queryClient.invalidateQueries({ queryKey: ["conversations"] });
    },
  });
}

export function useConversationDetail(id: string | null): UseQueryResult<ConversationDetail> {
  return useQuery({
    queryKey: ["conversation", id],
    queryFn: () => api.get(`/api/conversations/${id}`),
    enabled: Boolean(id),
  });
}

type MessagesPage = { messages: ChatMessage[]; hasMore: boolean };

export function useMessages(conversationId: string | null) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ["messages", conversationId],
    queryFn: () => api.get<MessagesPage>(`/api/conversations/${conversationId}/messages?limit=60`),
    enabled: Boolean(conversationId),
  });
  const [loadingOlder, setLoadingOlder] = useState(false);

  /** Prepend an older cursor page while preserving the current query cache. */
  const loadOlder = useCallback(async () => {
    if (!conversationId || loadingOlder) return;
    const cached = queryClient.getQueryData<MessagesPage>(["messages", conversationId]);
    if (!cached || !cached.hasMore || cached.messages.length === 0) return;
    const oldestSeq = cached.messages[0]!.seq;
    setLoadingOlder(true);
    try {
      const page = await api.get<MessagesPage>(
        `/api/conversations/${conversationId}/messages?before=${oldestSeq}&limit=50`
      );
      queryClient.setQueryData<MessagesPage>(["messages", conversationId], (old) => {
        const base = old ?? cached;
        const seen = new Set(base.messages.map((m) => m.id));
        const prepend = page.messages.filter((m) => !seen.has(m.id));
        return {
          messages: [...prepend, ...base.messages].sort((a, b) => a.seq - b.seq),
          hasMore: page.hasMore,
        };
      });
    } finally {
      setLoadingOlder(false);
    }
  }, [conversationId, loadingOlder, queryClient]);

  // Live updates via WS
  useWsEvents((event) => {
    const type = event["type"];
    const eventConv = event["conversationId"] as string | undefined;
    // Conversation list (ordering, previews, unread badges) is global: any
    // message event in any conversation can change it.
    if (type === "message:new" || type === "message:updated" || type === "message:deleted" || type === "message:reactions" || type === "poll:updated" || type === "checklist:updated") {
      queryClient.invalidateQueries({ queryKey: ["conversations"] });
    }
    if (!conversationId) return;
    if (type === "message:new" && eventConv === conversationId) {
      const message = event["message"] as ChatMessage;
      queryClient.setQueryData<MessagesPage>(["messages", conversationId], (old) => {
        if (!old) return { messages: [message], hasMore: false };
        if (old.messages.some((m) => m.id === message.id)) return old;
        return { ...old, messages: [...old.messages, message] };
      });
    }
    if ((type === "message:updated" || type === "message:deleted" || type === "message:reactions") && eventConv === conversationId) {
      queryClient.invalidateQueries({ queryKey: ["messages", conversationId] });
    }
    if ((type === "poll:updated" || type === "checklist:updated") && eventConv === conversationId) {
      const targetId = event["messageId"] as string;
      queryClient.setQueryData<MessagesPage>(["messages", conversationId], (old) => {
        if (!old) return old;
        return {
          ...old,
          messages: old.messages.map((msg) => {
            if (msg.id !== targetId) return msg;
            if (type === "poll:updated") {
              const incoming = event["poll"] as ChatPoll;
              // Broadcast payloads never carry viewer-specific votes; keep ours.
              return { ...msg, poll: { ...incoming, myVotes: msg.poll?.myVotes ?? [] } };
            }
            return { ...msg, checklist: event["checklist"] as ChatChecklist };
          }),
        };
      });
    }
    if (type === "receipts" && eventConv === conversationId) {
      queryClient.invalidateQueries({ queryKey: ["messages", conversationId] });
    }
    if (type === "conversation:updated" && (eventConv === conversationId || !eventConv)) {
      queryClient.invalidateQueries({ queryKey: ["conversations"] });
      queryClient.invalidateQueries({ queryKey: ["conversation", conversationId] });
    }
  });

  return { ...query, loadOlder, loadingOlder };
}

/**
 * Subscribe the connection to a conversation room while it is open. Room
 * subscription is required to receive ephemeral `typing`/`read` events.
 */
export function useConversationRoom(conversationId: string | null) {
  useEffect(() => {
    if (!conversationId) return;
    const ws = getWs();
    ws.send({ type: "subscribe", conversationId });
    return () => {
      ws.send({ type: "unsubscribe", conversationId });
    };
  }, [conversationId]);
}

export function useTypingSender(conversationId: string | null) {
  const lastSent = useRef(0);
  return {
    sendTyping: () => {
      if (!conversationId) return;
      const now = Date.now();
      if (now - lastSent.current > 3000) {
        lastSent.current = now;
        getWs().send({ type: "typing", conversationId });
      }
    },
  };
}

export function useReadMarker(conversationId: string | null, uptoSeq: number | null) {
  const queryClient = useQueryClient();
  const lastMarked = useRef<{ conversationId: string | null; seq: number }>({ conversationId: null, seq: 0 });
  useEffect(() => {
    if (!conversationId || uptoSeq === null) return;
    // Track the read cursor per conversation so switching chats never skips marks.
    if (lastMarked.current.conversationId !== conversationId) {
      lastMarked.current = { conversationId, seq: 0 };
    }
    if (uptoSeq <= lastMarked.current.seq) return;
    lastMarked.current.seq = uptoSeq;
    getWs().send({ type: "read", conversationId, seq: uptoSeq });
    // Server advances lastReadSeq without echoing to the reader; refresh the
    // list shortly after so unread badges clear.
    const timer = setTimeout(() => {
      queryClient.invalidateQueries({ queryKey: ["conversations"] });
    }, 350);
    return () => clearTimeout(timer);
  }, [conversationId, uptoSeq, queryClient]);
}

export function useUsersSearch(q: string) {
  return useQuery({
    queryKey: ["users-search", q],
    queryFn: () => api.get<{ messages: unknown[]; users: Array<{ id: string; username: string; displayName: string; avatarFileId: string | null; statusText: string }> }>(`/api/search?q=${encodeURIComponent(q)}&scope=users`),
    enabled: q.trim().length >= 2,
    placeholderData: (prev) => prev,
  });
}

export function useGlobalSearch(q: string, conversationId?: string) {
  return useQuery({
    queryKey: ["global-search", q, conversationId],
    queryFn: () =>
      api.get<{
        messages: Array<{ id: string; conversationId: string; conversationTitle: string | null; conversationType: string; snippet: string; createdAt: string; sender: { displayName: string } | null }>;
        users: Array<{ id: string; username: string; displayName: string; avatarFileId: string | null }>;
      }>(`/api/search?q=${encodeURIComponent(q)}${conversationId ? `&conversationId=${conversationId}` : ""}`),
    enabled: q.trim().length >= 2,
    placeholderData: (prev) => prev,
  });
}

export interface AiConversationSummary {
  id: string;
  title: string;
  modelId: string | null;
  updatedAt: string;
  lastMessage: string | null;
}

export interface AiModelInfo {
  provider: string;
  providerName: string;
  modelKey: string;
  displayName: string;
  contextWindow: number;
  supportsTools: boolean;
  supportsVision: boolean;
}

export function useAiConversations() {
  return useQuery({
    queryKey: ["ai-conversations"],
    queryFn: () => api.get<{ conversations: AiConversationSummary[] }>("/api/ai/conversations"),
  });
}

export function useAiModels() {
  return useQuery({
    queryKey: ["ai-models"],
    queryFn: () =>
      api.get<{
        models: AiModelInfo[];
        usage: { tokensToday: number; tokensThisMonth: number; dailyLimit: number; costEstimateMonth: number };
        settings: { dailyTokenLimit: number; allowTools: boolean; providerConsent: boolean; defaultModelId?: string } | null;
      }>("/api/ai/models"),
  });
}

export interface AiMessage {
  id: string;
  role: string;
  content: string;
  model?: string | null;
  createdAt: string;
}

export function useAiMessages(conversationId: string | null) {
  return useQuery({
    queryKey: ["ai-messages", conversationId],
    queryFn: () =>
      api.get<{ conversation: { id: string; title: string; messages: AiMessage[] } }>(`/api/ai/conversations/${conversationId}`),
    enabled: Boolean(conversationId),
  });
}

/** Upload an attachment and return the file asset metadata. */
export async function uploadFile(file: File): Promise<{ id: string; name: string; mimeType: string; size: number }> {
  const res = await api.upload<{ file: { id: string; name: string; mimeType: string; size: number } }>("/api/files/upload", file);
  return res.file;
}

/** Upload with progress events and abort support. */
export async function uploadFileWithProgress(
  file: File,
  options: { onProgress?: (percent: number) => void; signal?: AbortSignal } = {}
): Promise<{ id: string; name: string; mimeType: string; size: number }> {
  const res = await uploadWithProgress<{ file: { id: string; name: string; mimeType: string; size: number } }>(
    "/api/files/upload",
    file,
    options
  );
  return res.file;
}
