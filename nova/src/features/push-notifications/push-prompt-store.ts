"use client";

import { create } from "zustand";

interface PushPromptState {
  visible: boolean;
  /** Optional reason shown inside the dialog (e.g. "settings" or "auto"). */
  source: "auto" | "settings";
  open: (source?: "auto" | "settings") => void;
  close: () => void;
}

export const usePushPromptStore = create<PushPromptState>((set) => ({
  visible: false,
  source: "auto",
  open: (source = "auto") => set({ visible: true, source }),
  close: () => set({ visible: false }),
}));
