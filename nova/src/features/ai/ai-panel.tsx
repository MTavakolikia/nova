"use client";

import { useEffect, useRef, useState } from "react";
import { X, Plus, Send, Square, Loader2, Sparkles, Bot } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { api } from "@/lib/api";
import { useSessionStore } from "@/stores/session-store";
import { t, formatNumber } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useAiConversations, useAiMessages, useAiModels } from "@/hooks/use-app-data";
import { getWs } from "@/hooks/use-ws";

interface AiMsg {
  id: string;
  role: string;
  content: string;
  model?: string | null;
}

/**
 * AI assistant panel: streaming chat, model selection per conversation,
 * usage indicators, stop-generation. Sends only the AI conversation's own
 * context to the provider — messenger content enters exclusively through
 * explicitly-invoked, authorization-checked tools.
 */
export function AiPanel({ onClose }: { onClose: () => void }) {
  const locale = useSessionStore((s) => s.locale);
  const queryClient = useQueryClient();
  const { data: convData, isSuccess: convsLoaded } = useAiConversations();
  const { data: modelsData } = useAiModels();
  const [activeId, setActiveId] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [streamText, setStreamText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [selectedModel, setSelectedModel] = useState<{ provider: string; modelKey: string } | null>(null);
  const [showModelPicker, setShowModelPicker] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  const { data: messagesData } = useAiMessages(activeId);
  const messages: AiMsg[] = messagesData?.conversation.messages ?? [];

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, streamText]);

  async function createConversation() {
    const res = await api.post<{ conversation: { id: string } }>("/api/ai/conversations", {
      providerKey: selectedModel?.provider,
      modelKey: selectedModel?.modelKey,
    });
    setActiveId(res.conversation.id);
    queryClient.invalidateQueries({ queryKey: ["ai-conversations"] });
    queryClient.invalidateQueries({ queryKey: ["ai-messages", res.conversation.id] });
    return res.conversation.id;
  }

  const autoCreated = useRef(false);
  useEffect(() => {
    // Only auto-create when the list has actually loaded AND is empty —
    // otherwise every mount would spawn a fresh conversation while the
    // list query was still in flight.
    if (!autoCreated.current && convsLoaded && (convData?.conversations.length ?? 0) === 0) {
      autoCreated.current = true;
      createConversation().catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [convData, convsLoaded]);

  useEffect(() => {
    if (!activeId && convData?.conversations.length) setActiveId(convData.conversations[0]!.id);
  }, [convData, activeId]);

  async function send() {
    if (!activeId || !input.trim() || streaming) return;
    const text = input.trim();
    setInput("");
    setError(null);
    setStreaming(true);
    setStreamText("");
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const res = await fetch(`/api/ai/conversations/${activeId}/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          content: text,
          providerKey: selectedModel?.provider,
          modelKey: selectedModel?.modelKey,
        }),
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        const payload = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        throw new Error(payload?.error?.message ?? "AI request failed");
      }
      // Parse the SSE stream
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let acc = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split("\n\n");
        buffer = frames.pop() ?? "";
        for (const frame of frames) {
          const lines = frame.split("\n");
          const ev = lines.find((l) => l.startsWith("event:"))?.slice(6).trim();
          const dataLine = lines.find((l) => l.startsWith("data:"))?.slice(5).trim();
          if (!ev || !dataLine) continue;
          const data = JSON.parse(dataLine) as { text?: string; message?: string };
          if (ev === "delta" && data.text) {
            acc += data.text;
            setStreamText(acc);
          } else if (ev === "error") {
            throw new Error(data.message ?? "Provider error");
          }
        }
      }
    } catch (err) {
      if ((err as Error).name !== "AbortError") {
        setError(err instanceof Error ? err.message : "AI request failed");
      }
    } finally {
      setStreaming(false);
      setStreamText("");
      abortRef.current = null;
      // Refresh persisted messages and usage counters after the turn completes
      if (activeId) queryClient.invalidateQueries({ queryKey: ["ai-messages", activeId] });
      queryClient.invalidateQueries({ queryKey: ["ai-conversations"] });
      queryClient.invalidateQueries({ queryKey: ["ai-models"] });
    }
  }

  const usage = modelsData?.usage;
  const models = modelsData?.models ?? [];

  return (
    <aside className="motion-ai-panel fixed inset-y-0 end-0 z-40 flex w-full md:w-[420px] flex-col border-s border-app bg-app shadow-2xl" aria-label="AI assistant">
      <header className="flex items-center gap-2 border-b border-app px-3 py-2.5">
        <Sparkles className="h-5 w-5 text-accent" />
        <h2 className="flex-1 text-sm font-semibold text-main">{t(locale, "aiChat")}</h2>
        {usage && (
          <span className="rounded-full bg-secondary px-2 py-0.5 text-xs text-secondary" title={t(locale, "usageToday")}>
            {formatNumber(usage.tokensToday, locale)} / {formatNumber(usage.dailyLimit, locale)}
          </span>
        )}
        <button type="button" onClick={() => createConversation()} className="rounded-lg p-1.5 text-secondary hover:bg-tertiary" title={t(locale, "newAiChat")}>
          <Plus className="h-5 w-5" />
        </button>
        <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-secondary hover:bg-tertiary" aria-label="Close">
          <X className="h-5 w-5" />
        </button>
      </header>

      {/* Conversation switcher + model picker */}
      <div className="flex items-center gap-2 border-b border-app px-3 py-2 text-xs">
        <select
          value={activeId ?? ""}
          onChange={(e) => setActiveId(e.target.value)}
          className="min-w-0 flex-1 rounded-lg bg-secondary px-2 py-1.5 text-main outline-none"
          aria-label="AI conversation"
        >
          {(convData?.conversations ?? []).map((c) => (
            <option key={c.id} value={c.id}>{c.title}</option>
          ))}
        </select>
        <button
          type="button"
          onClick={() => setShowModelPicker((v) => !v)}
          className="shrink-0 rounded-lg bg-secondary px-2 py-1.5 text-secondary hover:text-main"
          title={t(locale, "model")}
        >
          <Bot className="inline h-4 w-4 rtl:ml-1" />
          {selectedModel ? selectedModel.modelKey : t(locale, "model")}
        </button>
      </div>
      {showModelPicker && (
        <div className="border-b border-app px-3 py-2">
          {models.map((m) => (
            <button
              key={`${m.provider}/${m.modelKey}`}
              type="button"
              onClick={() => {
                setSelectedModel({ provider: m.provider, modelKey: m.modelKey });
                setShowModelPicker(false);
              }}
              className={cn(
                "block w-full rounded-lg px-2 py-1.5 text-start text-xs hover:bg-secondary",
                selectedModel?.modelKey === m.modelKey && "bg-secondary text-accent"
              )}
            >
              <span className="block font-medium text-main">{m.displayName}</span>
              <span className="text-secondary">
                {m.providerName} · {formatNumber(m.contextWindow, locale)} ctx {m.supportsTools ? "· tools" : ""}
              </span>
            </button>
          ))}
          {models.length === 0 && <p className="px-2 py-1 text-xs text-secondary">…</p>}
        </div>
      )}

      <p className="px-3 py-1.5 text-[11px] leading-snug text-secondary bg-secondary/50">
        ℹ️ {t(locale, "aiConsentNote")}
      </p>

      {/* Messages */}
      <div ref={scrollRef} className="nova-scroll flex-1 overflow-y-auto px-3 py-3">
        {messages.map((m) => (
          <div key={m.id} className={cn("mb-3 flex", m.role === "user" ? "justify-end" : "justify-start")}>
            <div
              className={cn(
                "max-w-[90%] rounded-2xl px-3 py-2 text-sm",
                m.role === "user" ? "bg-accent text-white rounded-ee-sm" : "bg-secondary text-main rounded-es-sm border border-app"
              )}
            >
              {m.role === "assistant" ? (
                <div className="ai-markdown">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{m.content}</ReactMarkdown>
                </div>
              ) : (
                <p className="whitespace-pre-wrap break-words">{m.content}</p>
              )}
              {m.model && <p className="mt-1 text-[10px] text-white/60">{m.model}</p>}
            </div>
          </div>
        ))}
        {streaming && (
          <div className="mb-3 flex justify-start">
            <div className="motion-ai-panel ai-markdown max-w-[90%] rounded-2xl rounded-es-sm border border-app bg-secondary px-3 py-2 text-sm text-main">
              {streamText ? (
                <>
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{streamText}</ReactMarkdown>
                  <span
                    className="motion-streaming-cursor ms-0.5 inline-block h-4 w-1.5 translate-y-0.5 rounded-sm bg-accent align-baseline"
                    aria-hidden="true"
                    data-testid="ai-streaming-cursor"
                  />
                </>
              ) : (
                <Loader2 className="h-4 w-4 animate-spin text-secondary" />
              )}
            </div>
          </div>
        )}
        {error && <p className="mb-2 text-xs text-danger">{error}</p>}
        <div ref={bottomRef} />
      </div>

      {/* Composer */}
      <div className="flex items-end gap-2 border-t border-app px-3 py-2.5">
        <textarea
          value={input}
          rows={1}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
          placeholder={t(locale, "typeMessage")}
          className="max-h-32 min-h-[40px] flex-1 resize-none rounded-2xl bg-tertiary px-3 py-2 text-sm text-main outline-none focus:ring-2 focus:ring-accent/30"
        />
        {streaming ? (
          <button
            type="button"
            onClick={() => abortRef.current?.abort()}
            className="rounded-full bg-danger p-2.5 text-white"
            title={t(locale, "stopGeneration")}
          >
            <Square className="h-4 w-4" />
          </button>
        ) : (
          <button
            type="button"
            onClick={send}
            disabled={!input.trim() || !activeId}
            className="rounded-full bg-accent p-2.5 text-white disabled:opacity-40"
            aria-label={t(locale, "send")}
          >
            <Send className="h-4 w-4 rtl:-scale-x-100" />
          </button>
        )}
      </div>
      <p className="px-3 pb-2 text-[10px] text-secondary">
        {t(locale, "e2eeUnavailable")}
      </p>
    </aside>
  );
}

void getWs;
