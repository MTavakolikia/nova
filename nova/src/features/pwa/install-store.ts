"use client";

import { create } from "zustand";

interface InstallActivityStore {
  /** True while a conversation is open (suppresses the install popup). */
  conversationActive: boolean;
  typing: boolean;
  setConversationActive: (value: boolean) => void;
  setTyping: (value: boolean) => void;
}

export const useInstallActivityStore = create<InstallActivityStore>((set) => ({
  conversationActive: false,
  typing: false,
  setConversationActive: (value) => set({ conversationActive: value }),
  setTyping: (value) => set({ typing: value }),
}));
