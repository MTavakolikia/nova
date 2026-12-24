"use client";

import { useEffect, useState } from "react";
import { PhoneOff } from "lucide-react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useSessionStore, type CurrentUser } from "@/stores/session-store";
import { api } from "@/lib/api";
import { t } from "@/lib/i18n";
import { Sidebar } from "./sidebar";
import { ChatList } from "./chat-list";
import { ConversationView } from "./conversation";
import { AiPanel } from "@/features/ai/ai-panel";
import { SettingsPanel } from "@/features/settings/settings-panel";
import { ContactsDialog } from "@/features/contacts/contacts-dialog";
import { AdminPanel } from "@/features/admin/admin-panel";
import { useWsEvents } from "@/hooks/use-ws";

export type NavSection = "all" | "private" | "groups" | "channels" | "saved" | "contacts" | "calls" | "ai" | "settings" | "admin";

export function Workspace() {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false, staleTime: 5000 } },
      })
  );
  const setUser = useSessionStore((s) => s.setUser);
  const locale = useSessionStore((s) => s.locale);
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
        // Deep link support (e.g. arriving from an accepted invite link).
        const chatParam = new URLSearchParams(window.location.search).get("chat");
        if (chatParam) {
          setActiveChat(chatParam);
          setMobileView("chat");
        }
      })
      .catch(() => window.location.assign("/login"));
  }, [setUser, setLocale, setTheme]);

  // WS connectivity indicator + notifications
  useWsEvents((event) => {
    if (event["type"] === "hello") setWsConnected(true);
    if (event["type"] === "ws:closed") setWsConnected(false);
    if (event["type"] === "notification") {
      const n = event["notification"] as { title?: string; body?: string; conversationId?: string } | undefined;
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

  async function handleLogout() {
    try {
      await api.post("/api/auth/logout", {});
    } catch {
      /* cookie/session already invalid */
    }
    useSessionStore.getState().setUser(null);
    window.location.assign("/login");
  }

  return (
    <QueryClientProvider client={queryClient}>
      <div className="workspace-shell flex h-dvh overflow-hidden bg-app text-main">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:absolute focus:start-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-accent focus:px-3 focus:py-2 focus:text-sm focus:text-white"
        >
          {t(locale, "skipToContent")}
        </a>

        {/* Desktop sidebar */}
        <aside className="hidden shrink-0 md:flex">
          <Sidebar
            section={section}
            onSection={(s) => {
              setSection(s);
              if (s === "contacts") setContactsOpen(true);
              if (s === "ai") setAiOpen(true);
              if (s === "settings") setAiOpen(false);
              if (s === "admin") setActiveChat(null);
            }}
            onLogout={handleLogout}
            connected={wsConnected}
          />
        </aside>

        {/* Chat list */}
        <div
          className={`${
            mobileView === "chat" ? "hidden md:flex" : "flex"
          } w-full shrink-0 flex-col border-e border-app bg-app md:w-[320px] lg:w-[340px]`}
        >
          <ChatList
            section={section}
            activeChat={activeChat}
            onOpenChat={handleOpenChat}
            onNewContacts={() => setContactsOpen(true)}
            onOpenAdmin={() => {
              setSection("admin");
              setActiveChat(null);
              setMobileView("chat");
            }}
          />
        </div>

        {/* Conversation / section content */}
        <main
          id="main-content"
          className={`${
            mobileView === "list" ? "hidden md:flex" : "flex"
          } chat-canvas min-w-0 flex-1 flex-col`}
        >
          {section === "admin" && (
            <AdminPanel
              onBack={() => {
                setSection("all");
                setMobileView("list");
              }}
            />
          )}
          {section === "settings" ? (
            <SettingsPanel />
          ) : section === "admin" ? null : section === "calls" ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-app bg-secondary text-secondary">
                <PhoneOff className="h-7 w-7" />
              </div>
              <h2 className="text-base font-semibold text-main">{t(locale, "calls")}</h2>
              <p className="max-w-sm text-sm text-secondary">{t(locale, "callsUnavailable")}</p>
            </div>
          ) : (
            <ConversationView
              conversationId={activeChat}
              onBack={() => setMobileView("list")}
              onLeft={() => {
                setActiveChat(null);
                setMobileView("list");
              }}
              onOpenAi={() => setAiOpen((v) => !v)}
            />
          )}
        </main>

        {/* AI assistant panel (desktop overlay / mobile full) */}
        {aiOpen && <AiPanel onClose={() => setAiOpen(false)} />}

        <ContactsDialog
          open={contactsOpen}
          onClose={() => {
            setContactsOpen(false);
            if (section === "contacts") setSection("all");
          }}
          onOpenChat={handleOpenChat}
        />
      </div>
    </QueryClientProvider>
  );
}
