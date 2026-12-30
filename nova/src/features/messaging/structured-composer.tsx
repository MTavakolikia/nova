"use client";

import { useState } from "react";
import { Plus, Trash2, X } from "lucide-react";
import { api } from "@/lib/api";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useSessionStore } from "@/stores/session-store";
import type { ChatMessage } from "@/hooks/use-app-data";

export type StructuredKind = "POLL" | "QUIZ" | "CHECKLIST";

/**
 * Composer dialog for structured messages. Client validation is a convenience;
 * the server re-validates every field with zod and enforces authorization.
 */
export function StructuredComposer({
  conversationId,
  initialKind,
  onClose,
  onSent,
}: {
  conversationId: string;
  initialKind: StructuredKind;
  onClose: () => void;
  onSent: (message: ChatMessage) => void;
}) {
  const locale = useSessionStore((s) => s.locale);
  const [kind, setKind] = useState<StructuredKind>(initialKind);
  const [question, setQuestion] = useState("");
  const [options, setOptions] = useState<string[]>(["", ""]);
  const [correctIndex, setCorrectIndex] = useState(0);
  const [anonymous, setAnonymous] = useState(true);
  const [allowMultiple, setAllowMultiple] = useState(false);
  const [checklistTitle, setChecklistTitle] = useState("");
  const [checklistText, setChecklistText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isPoll = kind !== "CHECKLIST";

  async function submit() {
    if (submitting) return;
    setError(null);
    let body: Record<string, unknown>;
    if (isPoll) {
      const cleaned = options.map((o) => o.trim()).filter(Boolean);
      if (!question.trim()) {
        setError(t(locale, "question"));
        return;
      }
      if (cleaned.length < 2) {
        setError(t(locale, "addOption"));
        return;
      }
      const safeCorrect = Math.min(correctIndex, cleaned.length - 1);
      body = {
        type: kind,
        content: "",
        poll: {
          question: question.trim(),
          options: cleaned,
          anonymous: kind === "QUIZ" ? true : anonymous,
          allowMultiple: kind === "QUIZ" ? false : allowMultiple,
          quiz: kind === "QUIZ",
          ...(kind === "QUIZ" ? { correctIndex: correctIndex <= cleaned.length - 1 ? correctIndex : safeCorrect } : {}),
        },
      };
    } else {
      const items = checklistText
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      if (items.length === 0) {
        setError(t(locale, "checklistItems"));
        return;
      }
      body = {
        type: "CHECKLIST",
        content: "",
        checklist: { title: checklistTitle.trim(), items },
      };
    }
    setSubmitting(true);
    try {
      const res = await api.post<{ message: ChatMessage }>(
        `/api/conversations/${conversationId}/messages`,
        body
      );
      onSent(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : t(locale, "errorGeneric"));
    } finally {
      setSubmitting(false);
    }
  }

  const tab = (value: StructuredKind, label: string) => (
    <button
      key={value}
      type="button"
      onClick={() => setKind(value)}
      aria-pressed={kind === value}
      className={cn(
        "rounded-lg px-3 py-1.5 text-sm font-medium transition-colors",
        kind === value ? "bg-accent text-white" : "bg-tertiary text-secondary hover:text-main"
      )}
    >
      {label}
    </button>
  );

  return (
    <form
      className="space-y-3 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex gap-1.5">
          {tab("POLL", t(locale, "poll"))}
          {tab("QUIZ", t(locale, "quiz"))}
          {tab("CHECKLIST", t(locale, "checklist"))}
        </div>
        <button type="button" onClick={onClose} aria-label={t(locale, "cancel")}>
          <X className="h-4 w-4 text-secondary" />
        </button>
      </div>

      {isPoll ? (
        <>
          <label className="block text-sm">
            <span className="mb-1 block text-xs font-medium text-secondary">{t(locale, "question")}</span>
            <input
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              maxLength={300}
              required
              autoFocus
              data-testid="structured-question"
              className="w-full rounded-xl border border-app bg-tertiary px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-accent/30"
            />
          </label>
          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-secondary">{t(locale, "options")}</span>
            {options.map((option, index) => (
              <div key={index} className="flex items-center gap-2">
                {kind === "QUIZ" && (
                  <input
                    type="radio"
                    name="quiz-correct"
                    checked={correctIndex === index}
                    onChange={() => setCorrectIndex(index)}
                    aria-label={`${t(locale, "correctAnswer")} ${index + 1}`}
                    className="h-4 w-4 accent-[var(--accent)]"
                  />
                )}
                <input
                  value={option}
                  onChange={(e) =>
                    setOptions((prev) => prev.map((value, i) => (i === index ? e.target.value : value)))
                  }
                  maxLength={100}
                  placeholder={`${t(locale, "options")} ${index + 1}`}
                  aria-label={`${t(locale, "options")} ${index + 1}`}
                  data-testid={`structured-option-${index}`}
                  className="min-w-0 flex-1 rounded-xl border border-app bg-tertiary px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-accent/30"
                />
                {options.length > 2 && (
                  <button
                    type="button"
                    onClick={() => {
                      setOptions((prev) => prev.filter((_, i) => i !== index));
                      setCorrectIndex((cur) => (cur >= index ? Math.max(0, cur - 1) : cur));
                    }}
                    aria-label={t(locale, "delete")}
                    className="rounded-lg p-1.5 text-secondary hover:bg-tertiary hover:text-danger"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
              </div>
            ))}
            {options.length < 10 && (
              <button
                type="button"
                onClick={() => setOptions((prev) => [...prev, ""])}
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-accent hover:bg-tertiary"
                data-testid="structured-add-option"
              >
                <Plus className="h-3.5 w-3.5" /> {t(locale, "addOption")}
              </button>
            )}
          </div>
          {kind === "POLL" && (
            <div className="flex flex-wrap gap-4 text-xs text-secondary">
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={anonymous} onChange={(e) => setAnonymous(e.target.checked)} className="accent-[var(--accent)]" />
                {t(locale, "anonymous")}
              </label>
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={allowMultiple} onChange={(e) => setAllowMultiple(e.target.checked)} className="accent-[var(--accent)]" />
                {t(locale, "multipleAnswers")}
              </label>
            </div>
          )}
        </>
      ) : (
        <>
          <label className="block text-sm">
            <span className="mb-1 block text-xs font-medium text-secondary">{t(locale, "checklistTitle")}</span>
            <input
              value={checklistTitle}
              onChange={(e) => setChecklistTitle(e.target.value)}
              maxLength={200}
              autoFocus
              data-testid="structured-checklist-title"
              className="w-full rounded-xl border border-app bg-tertiary px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-accent/30"
            />
          </label>
          <label className="block text-sm">
            <span className="mb-1 block text-xs font-medium text-secondary">{t(locale, "checklistItems")}</span>
            <textarea
              value={checklistText}
              onChange={(e) => setChecklistText(e.target.value)}
              rows={5}
              data-testid="structured-checklist-items"
              className="w-full resize-y rounded-xl border border-app bg-tertiary px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-accent/30"
            />
          </label>
        </>
      )}

      {error && <p className="text-xs text-danger" role="alert">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onClose} className="rounded-lg px-3 py-1.5 text-sm text-secondary hover:bg-tertiary">
          {t(locale, "cancel")}
        </button>
        <button
          type="submit"
          disabled={submitting}
          data-testid="structured-submit"
          className="rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
        >
          {t(locale, "sendStructured")}
        </button>
      </div>
    </form>
  );
}
