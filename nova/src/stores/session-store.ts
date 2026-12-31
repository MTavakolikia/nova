"use client";

import { create } from "zustand";
import type { Locale } from "@/lib/i18n";

export interface CurrentUser {
  id: string;
  email: string;
  username: string;
  displayName: string;
  role?: "USER" | "SUPER_ADMIN";
  bio?: string;
  statusText?: string;
  avatarFileId?: string | null;
  emailVerified: boolean;
  twoFactorEnabled?: boolean;
  privacy?: Record<string, string | boolean>;
  notifications?: Record<string, boolean | string>;
  preferences?: {
    theme?: "light" | "dark" | "system";
    locale?: Locale;
    aiConsent?: boolean;
    /** Centralized animation preferences persisted per account. */
    motion?: Record<string, unknown>;
    /** Visual personalization persisted per account. */
    appearance?: {
      accent?: string;
      density?: string;
      fontSize?: string;
    };
  };
}

interface SessionState {
  user: CurrentUser | null;
  locale: Locale;
  theme: "light" | "dark" | "system";
  setUser: (user: CurrentUser | null) => void;
  setLocale: (locale: Locale) => void;
  setTheme: (theme: "light" | "dark" | "system") => void;
}

export const useSessionStore = create<SessionState>((set) => ({
  user: null,
  locale: "en",
  theme: "system",
  setUser: (user) => {
    set({ user });
    if (user?.preferences?.locale) set({ locale: user.preferences.locale });
    if (user?.preferences?.theme) set({ theme: user.preferences.theme });
  },
  setLocale: (locale) => {
    set({ locale });
    document.cookie = `nova_locale=${locale}; path=/; max-age=31536000; samesite=lax`;
    document.documentElement.lang = locale;
    document.documentElement.dir = locale === "fa" ? "rtl" : "ltr";
  },
  setTheme: (theme) => {
    set({ theme });
    document.cookie = `nova_theme=${theme}; path=/; max-age=31536000; samesite=lax`;
    applyTheme(theme);
  },
}));

export function applyTheme(theme: "light" | "dark" | "system") {
  const dark =
    theme === "dark" ||
    (theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.toggle("dark", dark);
}

// Live presence/typing state shared across components
interface RealtimeState {
  onlineIds: Set<string>;
  typing: Map<string, number>; // conversationId -> timestamp of last typing event
  setPresence: (ids: string[]) => void;
  setTyping: (conversationId: string) => void;
  clearTyping: (conversationId: string) => void;
  clearTypingIfStale: (conversationId: string) => void;
}

export const useRealtimeStore = create<RealtimeState>((set) => ({
  onlineIds: new Set<string>(),
  typing: new Map<string, number>(),
  setPresence: (ids) => set({ onlineIds: new Set(ids) }),
  setTyping: (conversationId) =>
    set((s) => {
      const next = new Map(s.typing);
      next.set(conversationId, Date.now());
      return { typing: next };
    }),
  clearTyping: (conversationId) =>
    set((s) => {
      const next = new Map(s.typing);
      next.delete(conversationId);
      return { typing: next };
    }),
  clearTypingIfStale: (conversationId) =>
    set((s) => {
      const ts = s.typing.get(conversationId);
      if (ts !== undefined && Date.now() - ts > 4000) {
        const next = new Map(s.typing);
        next.delete(conversationId);
        return { typing: next };
      }
      return s;
    }),
}));
