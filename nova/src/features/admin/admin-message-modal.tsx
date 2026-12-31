"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Send, ShieldCheck, ArrowLeft, MessageSquare } from "lucide-react";
import { api } from "@/lib/api";
import { initialsOf, avatarGradient, cn } from "@/lib/utils";
import { errorMessage } from "./hooks";
import {
  ErrorBanner,
  Modal,
  dangerButtonClass,
  primaryButtonClass,
  secondaryButtonClass,
  textareaClass,
} from "./shared";
import type { AdminUser } from "./types";

type Step = "compose" | "review" | "sending" | "success";

/**
 * Admin "Send Message" flow: compose -> review -> sending -> success.
 * Messages are persisted through the normal messaging service, so they appear
 * in the admin-user conversation history, trigger realtime + notification
 * preferences, and are audited with the authenticated admin as sender.
 */
export function AdminMessageModal({
  user,
  onClose,
  onDone,
}: {
  user: AdminUser;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const queryClient = useQueryClient();
  const [step, setStep] = useState<Step>("compose");
  const [content, setContent] = useState("");
  const [silent, setSilent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conversationId, setConversationId] = useState<string | null>(null);

  const trimmed = content.trim();
  const canReview = trimmed.length > 0 && trimmed.length <= 20000;
  const busy = step === "sending";

  async function submit() {
    if (!canReview || busy) return;
    setError(null);
    setStep("sending");
    try {
      const res = await api.post<{ conversationId: string; message: { id: string } }>(
        `/api/admin/users/${user.id}/messages`,
        { content: trimmed, silent }
      );
      setConversationId(res.conversationId);
      setStep("success");
      onDone(`Message sent to ${user.displayName}`);
      void queryClient.invalidateQueries({ queryKey: ["admin", "audit"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "overview"] });
      void queryClient.invalidateQueries({ queryKey: ["conversations"] });
    } catch (err) {
      setError(errorMessage(err));
      setStep("review");
    }
  }

  return (
    <Modal title={`Send message to ${user.displayName}`} onClose={() => !busy && onClose()}>
      {/* Recipient identity */}
      <div className="mb-4 flex items-center gap-3 rounded-xl border border-app bg-secondary/60 p-3">
        <div
          className={cn(
            "flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-br text-xs font-semibold text-white",
            avatarGradient(user.id)
          )}
        >
          {user.avatarFileId ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={`/api/files/${user.avatarFileId}?inline=1`} alt="" className="h-full w-full rounded-full object-cover" />
          ) : (
            initialsOf(user.displayName)
          )}
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-main">{user.displayName}</p>
          <p className="truncate text-xs text-secondary">
            @{user.username} · {user.email}
          </p>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-accent/10 px-2 py-0.5 text-[10px] font-medium text-accent">
          <MessageSquare className="h-3 w-3" aria-hidden="true" /> Direct message
        </span>
      </div>

      {error && (
        <div className="mb-3">
          <ErrorBanner message={error} />
        </div>
      )}

      {step === "compose" && (
        <>
          <label htmlFor="admin-message-content" className="mb-1 block text-xs font-medium text-secondary">
            Message
          </label>
          <textarea
            id="admin-message-content"
            value={content}
            onChange={(e) => setContent(e.target.value)}
            rows={5}
            maxLength={20000}
            placeholder={`Write a message to ${user.displayName}…`}
            className={textareaClass}
            data-autofocus
          />
          <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-secondary">
            <span>Sent as you (the signed-in admin) via Nova direct messaging.</span>
            <span>{trimmed.length}/20000</span>
          </div>
          <label className="mt-3 flex cursor-pointer items-start gap-2 rounded-xl border border-app bg-secondary/40 p-3 text-xs">
            <input
              type="checkbox"
              checked={silent}
              onChange={(e) => setSilent(e.target.checked)}
              className="mt-0.5 h-4 w-4 accent-[var(--accent)]"
            />
            <span>
              <span className="block font-medium text-main">Send silently</span>
              <span className="text-secondary">Deliver without in-app or push notifications.</span>
            </span>
          </label>
          <div className="mt-5 flex justify-end gap-2">
            <button type="button" className={secondaryButtonClass} onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className={primaryButtonClass}
              disabled={!canReview}
              onClick={() => {
                setError(null);
                setStep("review");
              }}
            >
              Review message
            </button>
          </div>
        </>
      )}

      {(step === "review" || step === "sending") && (
        <>
          <p className="mb-1 text-xs font-medium text-secondary">Review before sending</p>
          <div className="rounded-xl border border-app bg-app p-3">
            <p className="whitespace-pre-wrap break-words text-sm text-main">{trimmed}</p>
          </div>
          <p className="mt-2 flex items-start gap-1.5 text-[11px] text-secondary">
            <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
            This message will be saved in your private conversation with {user.displayName} and the action is recorded in the
            audit log. {silent ? "It will be delivered silently." : "Their notification preferences apply."}
          </p>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <button type="button" className={secondaryButtonClass} onClick={() => setStep("compose")} disabled={busy}>
              <ArrowLeft className="h-3.5 w-3.5 rtl:rotate-180" aria-hidden="true" /> Back to edit
            </button>
            <button type="button" className={primaryButtonClass} onClick={() => void submit()} disabled={busy}>
              <Send className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden="true" />
              {busy ? "Sending…" : "Send message"}
            </button>
          </div>
        </>
      )}

      {step === "success" && (
        <div className="text-center">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
            <CheckCircle2 className="h-6 w-6" aria-hidden="true" />
          </div>
          <h3 className="text-base font-semibold text-main">Message sent</h3>
          <p className="mx-auto mt-1 max-w-sm text-sm text-secondary">
            Your message to {user.displayName} is saved in your conversation history.
          </p>
          {conversationId && (
            <p className="mt-1 truncate text-[11px] text-secondary">Conversation: {conversationId}</p>
          )}
          <div className="mt-5 flex flex-col-reverse justify-center gap-2 sm:flex-row">
            <button
              type="button"
              className={secondaryButtonClass}
              onClick={() => {
                setContent("");
                setConversationId(null);
                setStep("compose");
              }}
            >
              Send another
            </button>
            <button type="button" className={dangerButtonClass} onClick={onClose}>
              Close
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
