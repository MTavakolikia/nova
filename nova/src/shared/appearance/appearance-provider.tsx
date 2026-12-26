"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/lib/api";
import { useSessionStore } from "@/stores/session-store";
import {
  applyAppearance,
  defaultAppearancePreferences,
  readStoredAppearance,
  sanitizeAppearancePreferences,
  writeStoredAppearance,
  type AppearancePreferences,
} from "./appearance";
import { AppearanceContext, type AppearanceSyncState } from "./appearance-context";

function isDefaultAppearance(prefs: AppearancePreferences): boolean {
  const defaults = defaultAppearancePreferences();
  return (
    prefs.accent === defaults.accent &&
    prefs.density === defaults.density &&
    prefs.fontSize === defaults.fontSize
  );
}

/**
 * Applies account-synced visual personalization (accent, density, font size).
 * Local preferences hydrate before login; authenticated server preferences
 * take precedence and updates are persisted to `User.prefsJson.appearance`.
 */
export function AppearanceProvider({ children }: { children: React.ReactNode }) {
  const [preferences, setPreferences] = useState<AppearancePreferences>(() => defaultAppearancePreferences());
  const [hydrated, setHydrated] = useState(false);
  const [syncState, setSyncState] = useState<AppearanceSyncState>("idle");
  const prefsRef = useRef(preferences);
  const syncRequestRef = useRef(0);
  const hydratedUserRef = useRef<string | null>(null);

  const userId = useSessionStore((s) => s.user?.id);
  const serverAppearance = useSessionStore((s) => s.user?.preferences?.appearance);

  useEffect(() => {
    const stored = readStoredAppearance();
    if (stored) {
      prefsRef.current = stored;
      setPreferences(stored);
      applyAppearance(stored);
    }
    setHydrated(true);
  }, []);

  useEffect(() => {
    prefsRef.current = preferences;
  }, [preferences]);

  const persistToServer = useCallback((next: AppearancePreferences) => {
    const currentUserId = useSessionStore.getState().user?.id;
    if (!currentUserId) {
      setSyncState("idle");
      return;
    }
    const requestId = ++syncRequestRef.current;
    setSyncState("syncing");
    api
      .patch("/api/settings", { preferences: { appearance: next } })
      .then(() => {
        if (syncRequestRef.current === requestId) setSyncState("synced");
      })
      .catch(() => {
        if (syncRequestRef.current === requestId) setSyncState("error");
      });
  }, []);

  const commit = useCallback(
    (next: AppearancePreferences, opts: { sync?: boolean } = {}) => {
      const clean = sanitizeAppearancePreferences(next);
      prefsRef.current = clean;
      setPreferences(clean);
      applyAppearance(clean);
      writeStoredAppearance(clean);
      const current = useSessionStore.getState().user;
      if (current) {
        useSessionStore.getState().setUser({
          ...current,
          preferences: { ...current.preferences, appearance: clean },
        });
      }
      if (opts.sync !== false) persistToServer(clean);
    },
    [persistToServer]
  );

  useEffect(() => {
    if (!hydrated) return;
    if (!userId) {
      hydratedUserRef.current = null;
      return;
    }
    if (hydratedUserRef.current === userId) return;
    hydratedUserRef.current = userId;

    if (serverAppearance && typeof serverAppearance === "object") {
      const clean = sanitizeAppearancePreferences(serverAppearance);
      prefsRef.current = clean;
      setPreferences(clean);
      applyAppearance(clean);
      writeStoredAppearance(clean);
      setSyncState("synced");
    } else if (!isDefaultAppearance(prefsRef.current)) {
      persistToServer(prefsRef.current);
    }
  }, [hydrated, userId, serverAppearance, persistToServer]);

  const setAppearance = useCallback(
    (patch: Partial<AppearancePreferences>) => {
      commit({ ...prefsRef.current, ...patch });
    },
    [commit]
  );

  const reset = useCallback(() => {
    commit(defaultAppearancePreferences());
  }, [commit]);

  const value = useMemo(
    () => ({ preferences, hydrated, syncState, setAppearance, reset }),
    [preferences, hydrated, syncState, setAppearance, reset]
  );

  return <AppearanceContext.Provider value={value}>{children}</AppearanceContext.Provider>;
}
