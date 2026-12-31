"use client";

import { useEffect, useState } from "react";
import { Bell, BellOff, BellRing, Loader2, ShieldCheck, X } from "lucide-react";
import { api } from "@/lib/api";
import { useSessionStore } from "@/stores/session-store";
import { Modal } from "@/components/ui/modal";
import { Button, IconButton } from "@/components/ui/primitives";
import { usePushPromptStore } from "./push-prompt-store";
import {
  registerPushSubscription,
  currentPushSubscription,
} from "./push-client";
import {
  pushSupport,
  recordPushDenied,
  recordPushDismissed,
} from "./push-state";

type Phase = "intro" | "working" | "denied" | "unsupported" | "unconfigured" | "error";

/**
 * Pre-permission explanation dialog ("Stay connected with Nova").
 *
 * The browser permission prompt is requested ONLY after the user explicitly
 * clicks "Enable notifications". We never call requestPermission on mount or
 * automatically. A denied permission shows recovery guidance and is never
 * auto-prompted again on this device.
 */
export function PushPermissionDialog({ configured }: { configured: boolean }) {
  const visible = usePushPromptStore((s) => s.visible);
  const closeStore = usePushPromptStore((s) => s.close);
  const [phase, setPhase] = useState<Phase>("intro");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) return;
    const support = pushSupport();
    if (!support.supported) {
      setPhase("unsupported");
      return;
    }
    if (!configured) {
      setPhase("unconfigured");
      return;
    }
    const permission = typeof Notification !== "undefined" ? Notification.permission : "default";
    if (permission === "denied") setPhase("denied");
    else setPhase("intro");
    setError(null);
  }, [visible, configured]);

  function dismiss() {
    if (phase === "working") return;
    recordPushDismissed(typeof window !== "undefined" ? window.localStorage : null, Date.now());
    closeStore();
  }

  async function enable() {
    setError(null);
    const support = pushSupport();
    if (!support.supported) {
      setPhase("unsupported");
      return;
    }
    if (!configured) {
      setPhase("unconfigured");
      return;
    }
    setPhase("working");
    let permission: NotificationPermission = Notification.permission;
    try {
      // Explicit click only: this is the single place the browser prompt is requested.
      if (permission === "default") permission = await Notification.requestPermission();
    } catch {
      permission = "denied";
    }
    if (permission === "denied") {
      recordPushDenied(typeof window !== "undefined" ? window.localStorage : null, Date.now());
      setPhase("denied");
      return;
    }
    if (permission !== "granted") {
      // User dismissed the browser prompt without choosing: treat as "Maybe later".
      recordPushDismissed(typeof window !== "undefined" ? window.localStorage : null, Date.now());
      setPhase("intro");
      closeStore();
      return;
    }

    try {
      const keyRes = await api.get<{ configured: boolean; publicKey: string | null }>("/api/push/public-key");
      if (!keyRes.configured || !keyRes.publicKey) {
        setPhase("unconfigured");
        return;
      }
      const existing = await currentPushSubscription();
      const previousEndpoint = existing?.endpoint;
      await registerPushSubscription(keyRes.publicKey, previousEndpoint);
      const res = await api.patch<{ notifications: Record<string, unknown> }>("/api/settings", {
        notifications: { pushEnabled: true },
      });
      const session = useSessionStore.getState();
      if (session.user) {
        session.setUser({
          ...session.user,
          notifications: {
            ...(session.user.notifications ?? {}),
            ...(res.notifications as Record<string, boolean>),
          },
        });
      }
      closeStore();
    } catch (err) {
      setPhase("error");
      setError(err instanceof Error ? err.message : "Could not enable notifications. Please try again.");
    }
  }

  if (!visible) return null;

  const working = phase === "working";

  return (
    <Modal
      open={visible}
      onClose={dismiss}
      label="Stay connected with Nova"
      dismissible={!working}
      closeOnBackdrop={!working}
      panelClassName="max-w-md p-0"
    >
      <div className="relative px-5 pt-6 text-center sm:px-6">
        <div className="absolute end-3 top-3">
          <IconButton label="Close" tooltip="Close" size="sm" variant="ghost" onClick={dismiss} disabled={working}>
            <X className="h-4 w-4" />
          </IconButton>
        </div>
        <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-gradient-to-br from-accent to-indigo-600 text-white shadow-lg shadow-accent/25">
          {phase === "denied" || phase === "unsupported" || phase === "unconfigured" ? (
            <BellOff className="h-8 w-8" aria-hidden="true" />
          ) : (
            <BellRing className="h-8 w-8" aria-hidden="true" />
          )}
        </div>
        <h2 className="text-lg font-semibold text-main">Stay connected with Nova</h2>
        <p className="mx-auto mt-1.5 max-w-sm text-sm text-secondary">
          {phase === "denied"
            ? "Notifications are blocked for Nova in this browser."
            : phase === "unsupported"
              ? "This browser doesn't support Web Push notifications."
              : phase === "unconfigured"
                ? "Push notifications aren't configured on this server yet."
                : "Get notified about new messages, mentions and calls even when Nova isn't open in a tab."}
        </p>
      </div>

      <div className="px-5 pb-5 pt-4 sm:px-6 sm:pb-6">
        {phase === "denied" && (
          <div role="alert" className="rounded-xl border border-app bg-secondary/70 p-3 text-start text-xs text-secondary">
            <p className="font-medium text-main">How to turn notifications back on</p>
            <ul className="mt-1.5 list-disc space-y-1 ps-4">
              <li>Open your browser&apos;s site settings for this Nova address.</li>
              <li>Set Notifications to &ldquo;Allow&rdquo;, then reload Nova.</li>
              <li>On iPhone/iPad, install Nova to the Home Screen first, then allow notifications in iOS Settings.</li>
            </ul>
            <p className="mt-2">We won&apos;t ask again automatically on this device.</p>
          </div>
        )}

        {phase === "unsupported" && (
          <div className="rounded-xl border border-app bg-secondary/70 p-3 text-start text-xs text-secondary">
            <p>
              For notifications on iPhone or iPad, add Nova to your Home Screen (Share &rarr; Add to Home Screen) and open it
              from there. On desktop, try a current version of Chrome, Edge or Firefox over HTTPS.
            </p>
          </div>
        )}

        {phase === "unconfigured" && (
          <div className="rounded-xl border border-app bg-secondary/70 p-3 text-start text-xs text-secondary">
            <p>
              In-app notifications still work while Nova is open. Ask your administrator to configure Web Push (VAPID keys) to
              enable background notifications.
            </p>
          </div>
        )}

        {(phase === "intro" || phase === "working") && (
          <div className="mb-4 space-y-2 rounded-xl border border-app bg-secondary/50 p-3 text-start">
            <p className="flex items-start gap-2 text-xs text-main">
              <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
              Message content stays hidden in notifications by default. You can change categories, previews, sound and quiet
              hours in Settings.
            </p>
            <p className="flex items-start gap-2 text-xs text-secondary">
              <Bell className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
              Your browser will ask for permission only after you choose Enable.
            </p>
          </div>
        )}

        {error && (
          <p role="alert" className="mb-3 rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger">
            {error}
          </p>
        )}

        {phase === "intro" || phase === "working" ? (
          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            <Button variant="secondary" className="flex-1" onClick={dismiss} disabled={working}>
              Maybe later
            </Button>
            <Button
              variant="primary"
              className="flex-1"
              onClick={() => void enable()}
              disabled={working}
              icon={working ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Bell className="h-4 w-4" aria-hidden="true" />}
            >
              Enable notifications
            </Button>
          </div>
        ) : (
          <div className="flex justify-center">
            <Button variant="secondary" onClick={dismiss}>
              Close
            </Button>
          </div>
        )}
      </div>
    </Modal>
  );
}
