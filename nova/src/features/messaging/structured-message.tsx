"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Check, Lock, Users } from "lucide-react";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import { useSessionStore } from "@/stores/session-store";
import type { ChatChecklist, ChatMessage, ChatPoll } from "@/hooks/use-app-data";

type MessagesPage = { messages: ChatMessage[]; hasMore: boolean };

function useMessageCacheUpdater(conversationId: string, messageId: string) {
  const queryClient = useQueryClient();
  return (patch: Partial<ChatMessage>) => {
    queryClient.setQueryData<MessagesPage>(["messages", conversationId], (old) => {
      if (!old) return old;
      return {
        ...old,
        messages: old.messages.map((m) => (m.id === messageId ? { ...m, ...patch } : m)),
      };
    });
  };
}

/** Poll / quiz card: server-authoritative voting, optimistic-free and accessible. */
export function PollCard({
  messageId,
  conversationId,
  poll,
  canClose,
}: {
  messageId: string;
  conversationId: string;
  poll: ChatPoll;
  canClose: boolean;
}) {
  const locale = useSessionStore((s) => s.locale);
  const updateCache = useMessageCacheUpdater(conversationId, messageId);
  const [pendingOption, setPendingOption] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [closing, setClosing] = useState(false);
  const isQuiz = poll.kind === "QUIZ";
  const answeredQuiz = isQuiz && poll.myVotes.length > 0;
  const locked = poll.closed || answeredQuiz || pendingOption !== null || closing;
  const maxVotes = Math.max(1, ...poll.options.map((o) => o.votes));

  async function vote(optionId: string) {
    if (locked) return;
    setError(null);
    setPendingOption(optionId);
    try {
      const res = await api.post<{ poll: ChatPoll }>(`/api/messages/${messageId}`, {
        action: "vote",
        optionId,
      });
      updateCache({ poll: res.poll });
    } catch (err) {
      setError(err instanceof Error ? err.message : t(locale, "pollVoteFailed"));
    } finally {
      setPendingOption(null);
    }
  }

  async function close() {
    if (closing) return;
    setClosing(true);
    setError(null);
    try {
      const res = await api.post<{ poll: ChatPoll }>(`/api/messages/${messageId}`, { action: "closePoll" });
      updateCache({ poll: res.poll });
    } catch (err) {
      setError(err instanceof Error ? err.message : t(locale, "pollVoteFailed"));
    } finally {
      setClosing(false);
    }
  }

  return (
    <div className="min-w-[220px] space-y-2" data-testid={`poll-${messageId}`}>
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-accent">
            {isQuiz ? t(locale, "quiz") : t(locale, "poll")}
            {poll.anonymous ? ` · ${t(locale, "anonymous")}` : ""}
          </p>
          <p className="mt-0.5 text-sm font-medium">{poll.question}</p>
        </div>
        {poll.closed && <Lock className="mt-0.5 h-4 w-4 shrink-0 text-secondary" aria-label={t(locale, "pollClosed")} />}
      </div>

      <div className="space-y-1.5" role="group" aria-label={poll.question}>
        {poll.options.map((option) => {
          const chosen = poll.myVotes.includes(option.id);
          const percent = poll.totalVotes > 0 ? Math.round((option.votes / poll.totalVotes) * 100) : 0;
          const showResult = poll.closed || chosen || isQuiz;
          const correct = isQuiz && option.isCorrect === true;
          const wrong = isQuiz && answeredQuiz && option.isCorrect === false && chosen;
          return (
            <button
              key={option.id}
              type="button"
              onClick={() => void vote(option.id)}
              disabled={locked}
              aria-pressed={chosen}
              aria-label={`${option.text} — ${option.votes} ${t(locale, "votes")}`}
              className={cn(
                "relative block w-full overflow-hidden rounded-xl border px-3 py-2 text-start text-sm transition-colors",
                chosen ? "border-accent" : "border-app",
                correct && "border-emerald-500",
                wrong && "border-danger",
                locked ? "cursor-default" : "hover:bg-tertiary"
              )}
              data-testid={`poll-option-${option.id}`}
            >
              {showResult && (
                <span
                  aria-hidden="true"
                  className={cn(
                    "absolute inset-y-0 start-0 rounded-e-lg opacity-20",
                    chosen ? "bg-accent" : correct ? "bg-emerald-500" : "bg-secondary"
                  )}
                  style={{ width: `${poll.totalVotes > 0 ? Math.round((option.votes / maxVotes) * 100) : 0}%` }}
                />
              )}
              <span className="relative flex items-center gap-2">
                <span className="min-w-0 flex-1 break-words">{option.text}</span>
                {chosen && <Check className="h-3.5 w-3.5 shrink-0 text-accent" />}
                {showResult && (
                  <span className="shrink-0 text-xs text-secondary">
                    {option.votes} · {percent}%
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </div>

      <div className="flex items-center justify-between gap-2 text-xs text-secondary">
        <span className="inline-flex items-center gap-1" data-testid={`poll-total-${messageId}`}>
          <Users className="h-3 w-3" /> {poll.totalVotes} {t(locale, "votes")}
        </span>
        <span>
          {poll.closed
            ? t(locale, "pollClosed")
            : poll.allowMultiple
              ? t(locale, "multipleAnswers")
              : t(locale, "singleAnswer")}
        </span>
      </div>
      {canClose && !poll.closed && (
        <button
          type="button"
          onClick={() => void close()}
          disabled={closing}
          className="rounded-lg border border-app px-2 py-1 text-xs text-secondary hover:bg-tertiary disabled:opacity-50"
          data-testid={`poll-close-${messageId}`}
        >
          {t(locale, "closePoll")}
        </button>
      )}
      {error && <p className="text-xs text-danger" role="alert">{error}</p>}
    </div>
  );
}

/** Collaborative checklist card; every conversation member can toggle items. */
export function ChecklistCard({
  messageId,
  conversationId,
  checklist,
}: {
  messageId: string;
  conversationId: string;
  checklist: ChatChecklist;
}) {
  const locale = useSessionStore((s) => s.locale);
  const meId = useSessionStore((s) => s.user?.id ?? null);
  const updateCache = useMessageCacheUpdater(conversationId, messageId);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const doneCount = checklist.items.filter((i) => i.done).length;

  async function toggle(itemId: string, next: boolean) {
    if (pending) return;
    setError(null);
    setPending(itemId);
    // Optimistic checkbox update: the server response remains authoritative.
    updateCache({
      checklist: {
        ...checklist,
        items: checklist.items.map((item) =>
          item.id === itemId
            ? { ...item, done: next, doneById: next ? meId : null, doneAt: next ? new Date().toISOString() : null }
            : item
        ),
      },
    });
    try {
      const res = await api.post<{ checklist: ChatChecklist }>(`/api/messages/${messageId}`, {
        action: "toggleChecklistItem",
        itemId,
        done: next,
      });
      updateCache({ checklist: res.checklist });
    } catch (err) {
      updateCache({ checklist });
      setError(err instanceof Error ? err.message : t(locale, "pollVoteFailed"));
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="min-w-[220px] space-y-1.5" data-testid={`checklist-${messageId}`}>
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium">{checklist.title || t(locale, "checklist")}</p>
        <span className="text-xs text-secondary" data-testid={`checklist-progress-${messageId}`}>
          {doneCount}/{checklist.items.length}
        </span>
      </div>
      <div className="h-1 overflow-hidden rounded-full bg-tertiary">
        <div
          className="h-full rounded-full bg-accent transition-all"
          style={{ width: `${checklist.items.length ? (doneCount / checklist.items.length) * 100 : 0}%` }}
        />
      </div>
      <ul className="space-y-0.5">
        {checklist.items.map((item) => (
          <li key={item.id}>
            <label className="flex cursor-pointer items-start gap-2 rounded-lg px-1 py-1 text-sm hover:bg-tertiary">
              <input
                type="checkbox"
                checked={item.done}
                disabled={pending === item.id}
                onChange={(e) => void toggle(item.id, e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-[var(--accent)]"
                data-testid={`checklist-item-${item.id}`}
              />
              <span className={cn("min-w-0 break-words", item.done && "text-secondary line-through")}>{item.text}</span>
            </label>
          </li>
        ))}
      </ul>
      {error && <p className="text-xs text-danger" role="alert">{error}</p>}
    </div>
  );
}
