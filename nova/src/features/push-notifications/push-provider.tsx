"use client";

import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { useSessionStore } from "@/stores/session-store";
import { useInstallActivityStore } from "@/features/pwa/install-store";
import { api } from "@/lib/api";
import { PushPermissionDialog } from "./push-prompt";
import { usePushPromptStore } from "./push-prompt-store";
import { refreshPushSubscriptionIfGranted } from "./push-client";
import {
  PUSH_PROMPT_DELAY_MS,
  canAutoPromptPush,
  permissionOf,
  pushSupport,
  readPushPromptStorage,
  type PushPermission,
} from "./push-state";

interface PushContextValue {
  configured: boolean;
  supported: boolean;
  permission: PushPermission;
  refreshPermission: () => void;
}

const PushContext = createContext<PushContextValue>({
  configured: false,
  supported: false,
  permission: "unsupported",
  refreshPermission: () => {},
});

export function usePushContext(): PushContextValue {
  return useContext(PushContext);
}

/**
 * Global Web Push lifecycle provider (mounted inside the authenticated
 * workspace):
 * - loads VAPID public config from the server (never secrets)
 * - refreshes an already-granted subscription on load and when the tab becomes
 *   visible again (endpoint rotation / metadata updates)
 * - auto-opens the pre-permission popup once after a delay, never while a
 *   conversation is active/typing, and respects device-local cooldown/denial
 * - renders the single PushPermissionDialog
 */
export function PushNotificationsProvider({ children }: { children: React.ReactNode }) {
  const user = useSessionStore((s) => s.user);
  const conversationActive = useInstallActivityStore((s) => s.conversationActive);
  const typing = useInstallActivityStore((s) => s.typing);
  const [configured, setConfigured] = useState(false);
  const [supported, setSupported] = useState(false);
  const [permission, setPermission] = useState<PushPermission>("default");
  const [configLoaded, setConfigLoaded] = useState(false);
  const openPrompt = usePushPromptStore((s) => s.open);

  function syncPermission() {
    const support = pushSupport();
    setSupported(support.supported);
    setPermission(permissionOf({ supported: support.supported, permission: typeof Notification !== "undefined" ? Notification.permission : undefined }));
  }

  useEffect(() => {
    syncPermission();
    const onChange = () => syncPermission();
    document.addEventListener("visibilitychange", onChange);
    window.addEventListener("focus", onChange);
    return () => {
      document.removeEventListener("visibilitychange", onChange);
      window.removeEventListener("focus", onChange);
    };
  }, []);

  // Load public push config (no secrets).
  useEffect(() => {
    let cancelled = false;
    api
      .get<{ configured: boolean; publicKey: string | null }>("/api/push/public-key")
      .then((res) => {
        if (cancelled) return;
        setConfigured(Boolean(res.configured && res.publicKey));
        setConfigLoaded(true);
      })
      .catch(() => {
        if (!cancelled) setConfigLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const pushEnabled = user?.notifications?.pushEnabled !== false;

  // Refresh an already-granted subscription on load and when the tab becomes visible.
  useEffect(() => {
    if (!configLoaded || !configured || permission !== "granted" || !pushEnabled) return;
    let cancelled = false;
    const refresh = () => {
      if (document.hidden) return;
      void refreshPushSubscriptionIfGranted({ pushEnabled }).catch(() => {
        /* network failures will retry on next visibility change */
      });
    };
    if (!cancelled) refresh();
    const onVisibility = () => {
      if (!document.hidden) refresh();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [configLoaded, configured, permission, pushEnabled]);

  // Auto-open the pre-permission popup after a delay when eligible.
  useEffect(() => {
    if (!configLoaded || !configured || !supported || !user) return;
    if (permission !== "default") return;
    if (conversationActive || typing) return;
    const eligible = canAutoPromptPush({
      supported,
      configured,
      permission,
      storage: readPushPromptStorage(typeof window !== "undefined" ? window.localStorage : null),
      now: Date.now(),
      pushEnabled,
    });
    if (!eligible) return;
    const timer = window.setTimeout(() => {
      if (document.hidden) return;
      // Re-check activity and cooldown at fire time.
      const activity = useInstallActivityStore.getState();
      if (activity.conversationActive || activity.typing) return;
      if (typeof Notification !== "undefined" && Notification.permission !== "default") return;
      const stillEligible = canAutoPromptPush({
        supported: true,
        configured: true,
        permission: "default",
        storage: readPushPromptStorage(window.localStorage),
        now: Date.now(),
        pushEnabled: useSessionStore.getState().user?.notifications?.pushEnabled !== false,
      });
      if (stillEligible) openPrompt("auto");
    }, PUSH_PROMPT_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [configLoaded, configured, supported, user, permission, conversationActive, typing, pushEnabled, openPrompt]);

  const value = useMemo<PushContextValue>(
    () => ({ configured, supported, permission, refreshPermission: syncPermission }),
    [configured, supported, permission]
  );

  return (
    <PushContext.Provider value={value}>
      {children}
      <PushPermissionDialog configured={configured} />
    </PushContext.Provider>
  );
}
