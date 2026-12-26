"use client";

import { createContext, useContext } from "react";
import type { AppearancePreferences } from "./appearance";

export type AppearanceSyncState = "idle" | "syncing" | "synced" | "error";

export interface AppearanceContextValue {
  preferences: AppearancePreferences;
  hydrated: boolean;
  syncState: AppearanceSyncState;
  setAppearance: (patch: Partial<AppearancePreferences>) => void;
  reset: () => void;
}

export const AppearanceContext = createContext<AppearanceContextValue | null>(null);

export function useAppearanceContext(): AppearanceContextValue {
  const value = useContext(AppearanceContext);
  if (!value) throw new Error("useAppearanceContext must be used inside <AppearanceProvider>");
  return value;
}
