"use client";

import { useEffect, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useSessionStore, type CurrentUser } from "@/stores/session-store";
import { api } from "@/lib/api";
import { Sidebar } from "./sidebar";
import { ChatList } from "./chat-list";
import { ConversationView } from "./conversation";
import { AiPanel } from "@/features/ai/ai-panel";
import { SettingsPanel } from "@/features/settings/settings-panel";
import { ContactsDialog } from "@/features/contacts/contacts-dialog";
import { useWsEvents } from "@/hooks/use-ws";

export type NavSection = "all" | "private" | "groups" | "channels" | "saved" | "contacts" | "calls" | "ai" | "settings";

export function Workspace() {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false, staleTime: 5000 } },
      })
  );
  const setUser = useSessionStore((s) => s.setUser);
  const setLocale = useSessionStore((s) => s.setLocale);
  const setTheme = useSessionStore((s) => s.setTheme);
  const [section, setSection] = useState<NavSection>("all");
  const [activeChat, setActiveChat] = useState<string | null>(null);
  const [mobileView, setMobileView] = useState<"list" | "chat">("list");
  const [aiOpen, setAiOpen] = useState(false);
  const [contactsOpen, setContactsOpen] = useState(false);
  const [wsConnected, setWsConnected] = useState(false);

  // Load the current user once; hydrate locale + theme.
  useEffect(() => {
    api
      .get<{ user: CurrentUser }>("/api/auth/me")
      .then((res) => {
        setUser(res.user);
        const prefs = res.user.preferences;
        if (prefs?.locale) setLocale(prefs.locale);
        if (prefs?.theme) setTheme(prefs.theme);
        document.documentElement.lang = prefs?.locale ?? "en";
        document.documentElement.dir = prefs?.locale === "fa" ? "rtl" : "ltr";
      })
      .catch(() => window.location.assign("/login"));
  }, [setUser, setLocale, setTheme]);

  // WS connectivity indicator + notifications
  useWsEvents((event) => {
    if (event["type"] === "hello") setWsConnected(true);
    if (event["type"] === "notification") {
      const n = event["notification"] as { title?: string; body?: string } | undefined;
      if (n && "Notification" in window && Notification.permission === "granted" && document.hidden) {
        new Notification(n.title ?? "Nova", { body: n.body ?? "" });
      }
    }
  });

  const handleOpenChat = (id: string) => {
    setActiveChat(id);
    setMobileView("chat");
    if (id.startsWith("ai-")) setAiOpen(true);
  };

  return (
    <QueryClientProvider client={queryClient}>
      <div className="flex h-screen overflow-hidden bg-app text-main" dir={undefined}>
        {/* Desktop sidebar */}
        <aside className="hidden md:flex">
          <Sidebar
            section={section}
            onSection={(s) => {
              setSection(s);
              if (s === "contacts") setContactsOpen(true);
              if (s === "ai") setAiOpen(true);
              if (s === "settings") setAiOpen(false);
            }}
            connected={wsConnected}
          />
        </aside>

        {/* Chat list */}
        <div className={`${mobileView === "chat" ? "hidden md:flex" : "flex"} w-full md:w-[320px] shrink-0 flex-col border-e border-app`}>
          <ChatList
            section={section}
            activeChat={activeChat}
            onOpenChat={handleOpenChat}
            onNewContacts={() => setContactsOpen(true)}
          />
        </div>

        {/* Conversation */}
        <main className={`${mobileView === "list" ? "hidden md:flex" : "flex"} flex-1 flex-col`}>
          {section === "settings" ? (
            <SettingsPanel />
          ) : (
            <ConversationView
              conversationId={activeChat}
              onBack={() => setMobileView("list")}
              onOpenAi={() => setAiOpen((v) => !v)}
            />
          )}
        </main>

        {/* AI assistant panel (desktop overlay / mobile full) */}
        {aiOpen && <AiPanel onClose={() => setAiOpen(false)} />}

        <ContactsDialog open={contactsOpen} onClose={() => setContactsOpen(false)} onOpenChat={handleOpenChat} />
      </div>
    </QueryClientProvider>
  );
}
