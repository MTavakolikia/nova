"use client";

import { useState } from "react";
import { api } from "@/lib/api";
import { useSessionStore } from "@/stores/session-store";
import { t } from "@/lib/i18n";
import { NewChatDialog } from "@/features/messaging/new-chat-dialog";

/** Quick access dialog: find people by username, manage blocks. */
export function ContactsDialog({
  open,
  onClose,
  onOpenChat,
}: {
  open: boolean;
  onClose: () => void;
  onOpenChat: (id: string) => void;
}) {
  return open ? <NewChatDialog kind="chat" onClose={onClose} onOpenChat={onOpenChat} /> : null;
}

void useSessionStore;
