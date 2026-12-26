"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/lib/api";
import { useSessionStore } from "@/stores/session-store";
import {
  MOTION_FEATURES,
  defaultMotionPreferences,
  isDefaultMotionPreferences,
  mergeMotionPreferences,
  motionCssVariables,
  motionDocumentAttributes,
  resolveMotionPreferences,
  sanitizeMotionPreferences,
  type MotionCategory,
  type MotionFeature,
  type MotionOverride,
  type MotionPreferences,
} from "./motion-config";
import { MotionContext, type MotionSyncState } from "./motion-context";
import { readStoredMotionPreferences, writeStoredMotionPreferences } from "./motion-preferences";

/**
 * App-wide motion provider.
 *
 * - Hydrates local preferences (pre-login) and authenticated server
 *   preferences (`User.prefsJson.motion`), applying changes immediately.
 * - Tracks OS `prefers-reduced-motion` live and forces animation off when set.
 * - Applies DOM attributes + CSS duration variables to <html>.
 * - Pauses decorative CSS animations while the tab is hidden.
 * - Persists updates to localStorage and, when authenticated, to
 *   `PATCH /api/settings` so settings follow the user across devices.
 */
export function MotionProvider({ children }: { children: React.ReactNode }) {
  const [preferences, setPreferences] = useState<MotionPreferences>(() => defaultMotionPreferences());
  const [hydrated, setHydrated] = useState(false);
  const [systemReducedMotion, setSystemReducedMotion] = useState(false);
  const [syncState, setSyncState] = useState<MotionSyncState>("idle");

  const prefsRef = useRef(preferences);
  const syncRequestRef = useRef(0);
  const hydratedUserRef = useRef<string | null>(null);

  const userId = useSessionStore((s) => s.user?.id);
  const serverMotion = useSessionStore((s) => s.user?.preferences?.motion);

  // 1. Read local preferences + OS reduced-motion preference on mount.
  useEffect(() => {
    const media =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;
    const applyReduced = () => setSystemReducedMotion(Boolean(media?.matches));
    applyReduced();

    const stored = readStoredMotionPreferences();
    if (stored) {
      prefsRef.current = stored;
      setPreferences(stored);
    }
    setHydrated(true);

    if (media) {
      if (typeof media.addEventListener === "function") media.addEventListener("change", applyReduced);
      else media.addListener?.(applyReduced);
    }
    return () => {
      if (media) {
        if (typeof media.removeEventListener === "function") media.removeEventListener("change", applyReduced);
        else media.removeListener?.(applyReduced);
      }
    };
  }, []);

  useEffect(() => {
    prefsRef.current = preferences;
  }, [preferences]);

  const resolution = useMemo(
    () => resolveMotionPreferences(preferences, { reducedMotion: systemReducedMotion }),
    [preferences, systemReducedMotion]
  );

  // 2. Reflect the resolved motion state on <html> for CSS + E2E assertions.
  useEffect(() => {
    if (!hydrated || typeof document === "undefined") return;
    const root = document.documentElement;
    for (const [name, value] of Object.entries(motionDocumentAttributes(resolution))) {
      root.setAttribute(name, value);
    }
    for (const [name, value] of Object.entries(motionCssVariables(resolution))) {
      root.style.setProperty(name, value);
    }
  }, [hydrated, resolution]);

  // 3. Pause decorative animations when the document is hidden.
  useEffect(() => {
    if (typeof document === "undefined") return;
    const applyVisibility = () => {
      document.documentElement.setAttribute(
        "data-motion-hidden",
        document.visibilityState === "hidden" ? "true" : "false"
      );
    };
    applyVisibility();
    document.addEventListener("visibilitychange", applyVisibility);
    return () => document.removeEventListener("visibilitychange", applyVisibility);
  }, []);

  const persistToServer = useCallback((next: MotionPreferences) => {
    const currentUserId = useSessionStore.getState().user?.id;
    if (!currentUserId) {
      setSyncState("idle");
      return;
    }
    const requestId = ++syncRequestRef.current;
    setSyncState("syncing");
    api
      .patch("/api/settings", { preferences: { motion: next } })
      .then(() => {
        if (syncRequestRef.current === requestId) setSyncState("synced");
      })
      .catch(() => {
        if (syncRequestRef.current === requestId) setSyncState("error");
      });
  }, []);

  const commit = useCallback(
    (next: MotionPreferences, opts: { sync?: boolean } = {}) => {
      const clean = sanitizeMotionPreferences(next);
      prefsRef.current = clean;
      setPreferences(clean);
      writeStoredMotionPreferences(clean);
      if (opts.sync !== false) persistToServer(clean);
    },
    [persistToServer]
  );

  // 4. Once per signed-in user, adopt server preferences (or seed the server
  //    from a non-default local preference so it follows the account).
  useEffect(() => {
    if (!hydrated) return;
    if (!userId) {
      hydratedUserRef.current = null;
      return;
    }
    if (hydratedUserRef.current === userId) return;
    hydratedUserRef.current = userId;

    if (serverMotion && typeof serverMotion === "object") {
      const clean = sanitizeMotionPreferences(serverMotion);
      prefsRef.current = clean;
      setPreferences(clean);
      writeStoredMotionPreferences(clean);
      setSyncState("synced");
    } else if (!isDefaultMotionPreferences(prefsRef.current)) {
      persistToServer(prefsRef.current);
    }
  }, [hydrated, userId, serverMotion, persistToServer]);

  const setMode = useCallback(
    (mode: MotionPreferences["mode"]) => {
      commit(mergeMotionPreferences(prefsRef.current, { mode }));
    },
    [commit]
  );

  const setCategory = useCallback(
    (category: MotionCategory, override: MotionOverride) => {
      commit(
        mergeMotionPreferences(prefsRef.current, {
          categories: { [category]: override },
        })
      );
    },
    [commit]
  );

  const setFeature = useCallback(
    (feature: MotionFeature, override: MotionOverride) => {
      commit(
        mergeMotionPreferences(prefsRef.current, {
          features: { [feature]: override },
        })
      );
    },
    [commit]
  );

  const resetCategory = useCallback(
    (category: MotionCategory) => {
      const featuresPatch: Partial<Record<MotionFeature, "inherit">> = {};
      for (const feature of MOTION_FEATURES[category]) {
        featuresPatch[feature] = "inherit";
      }
      commit(mergeMotionPreferences(prefsRef.current, { categories: { [category]: "inherit" }, features: featuresPatch }));
    },
    [commit]
  );

  const reset = useCallback(() => {
    commit(defaultMotionPreferences());
  }, [commit]);

  const value = useMemo(
    () => ({
      preferences,
      resolution,
      hydrated,
      systemReducedMotion,
      syncState,
      setMode,
      setCategory,
      setFeature,
      resetCategory,
      reset,
    }),
    [
      preferences,
      resolution,
      hydrated,
      systemReducedMotion,
      syncState,
      setMode,
      setCategory,
      setFeature,
      resetCategory,
      reset,
    ]
  );

  return <MotionContext.Provider value={value}>{children}</MotionContext.Provider>;
}
