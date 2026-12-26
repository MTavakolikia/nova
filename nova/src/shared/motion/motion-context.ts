"use client";

import { createContext, useContext } from "react";
import type {
  MotionCategory,
  MotionFeature,
  MotionOverride,
  MotionPreferences,
  MotionResolution,
} from "./motion-config";

export type MotionSyncState = "idle" | "syncing" | "synced" | "error";

export interface MotionContextValue {
  preferences: MotionPreferences;
  resolution: MotionResolution;
  /** False during SSR and the first client render (before local prefs load). */
  hydrated: boolean;
  /** OS `prefers-reduced-motion` state. */
  systemReducedMotion: boolean;
  syncState: MotionSyncState;
  setMode: (mode: MotionPreferences["mode"]) => void;
  setCategory: (category: MotionCategory, override: MotionOverride) => void;
  setFeature: (feature: MotionFeature, override: MotionOverride) => void;
  resetCategory: (category: MotionCategory) => void;
  reset: () => void;
}

export const MotionContext = createContext<MotionContextValue | null>(null);

export function useMotionContext(): MotionContextValue {
  const value = useContext(MotionContext);
  if (!value) {
    throw new Error("useMotionContext must be used inside <MotionProvider>");
  }
  return value;
}
