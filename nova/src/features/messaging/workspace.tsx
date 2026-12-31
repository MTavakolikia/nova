"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ArrowLeft, BookUser, Bookmark, LayoutGrid, MessageSquare, PhoneOff, Radio, Settings as SettingsIcon,
  ShieldCheck, Sparkles, User, Users,
} from "lucide-react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useSessionStore, type CurrentUser } from "@/stores/session-store";
import { api } from "@/lib/api";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { BottomSheet } from "@/components/ui/modal";
import { Sidebar } from "./sidebar";
import { ChatList } from "./chat-list";
import { ConversationView } from "./conversation";
import { AiPanel } from "@/features/ai/ai-panel";
import { SettingsPanel } from "@/features/settings/settings-panel";
import { ContactsDialog } from "@/features/contacts/contacts-dialog";
import { AdminPanel } from "@/features/admin/admin-panel";
import { useWsEvents } from "@/hooks/use-ws";
import { useInstallActivityStore } from "@/features/pwa/install-store";
import { PushNotificationsProvider } from "@/features/push-notifications/push-provider";

export type NavSection = "all" | "private" | "groups" | "channels" | "saved" | "contacts" | "calls" | "ai" | "settings" | "admin";

const MOBILE_NAV: Array<{ key: NavSection; icon: React.ComponentType<{ className?: string }>; labelKey: Parameters<typeof t>[1] }> = [
  { key: "all", icon: MessageSquare, labelKey: "allChats" },
  { key: "contacts", icon: BookUser, labelKey: "contacts" },
  { key: "ai", icon: Sparkles, labelKey: "aiAssistant" },
  { key: "settings", icon: SettingsIcon, labelKey: "settings" },
];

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
  const user = useSessionStore((s) => s.user);
  const [section, setSection] = useState<NavSection>("all");
  const [activeChat, setActiveChat] = useState<string | null>(null);
  const [mobileView, setMobileView] = useState<"list" | "chat">("list");
  const [aiOpen, setAiOpen] = useState(false);
  const [contactsOpen, setContactsOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [wsConnected, setWsConnected] = useState(false);
  const setConversationActive = useInstallActivityStore((s) => s.setConversationActive);

  // Track dynamic viewport height so the composer stays above the mobile
  // keyboard and the layout never relies on `100vh` (which overflows with
  // browser chrome / on-screen keyboards).
  useEffect(() => {
    const apply = () => {
      const height = window.visualViewport?.height ?? window.innerHeight;
      document.documentElement.style.setProperty("--app-height", `${Math.round(height)}px`);
    };
    apply();
    window.addEventListener("resize", apply);
    window.addEventListener("orientationchange", apply);
    window.visualViewport?.addEventListener("resize", apply);
    return () => {
      window.removeEventListener("resize", apply);
      window.removeEventListener("orientationchange", apply);
      window.visualViewport?.removeEventListener("resize", apply);
    };
  }, []);

  // Suppress the PWA install popup while a conversation is open.
  useEffect(() => {
    const inSectionPage = section === "settings" || section === "admin" || section === "calls";
    setConversationActive(Boolean(activeChat) && !inSectionPage);
  }, [activeChat, section, setConversationActive]);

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
        const params = new URLSearchParams(window.location.search);
        const chatParam = params.get("chat");
        if (chatParam) {
          setActiveChat(chatParam);
          setMobileView("chat");
        }
        const openParam = params.get("open");
        if (openParam === "contacts") setContactsOpen(true);
        if (openParam === "settings") {
          setSection("settings");
          setMobileView("chat");
        }
      })
      .catch(() => window.location.assign("/login"));
  }, [setUser, setLocale, setTheme]);

  // WS connectivity indicator + in-app notifications.
  // Note: when Web Push is active the service worker shows system
  // notifications; this in-page Notification is a fallback for sessions where
  // the user granted permission but has no push subscription.
  useWsEvents((event) => {
    if (event["type"] === "hello") setWsConnected(true);
    if (event["type"] === "ws:closed") setWsConnected(false);
    if (event["type"] === "notification") {
      const n = event["notification"] as { title?: string; body?: string; conversationId?: string } | undefined;
      if (
        n &&
        "Notification" in window &&
        Notification.permission === "granted" &&
        document.hidden &&
        !navigator.serviceWorker?.controller
      ) {
        new Notification(n.title ?? "Nova", { body: n.body ?? "" });
      }
    }
  });

  const handleOpenChat = useCallback((id: string) => {
    setActiveChat(id);
    setMobileView("chat");
    setContactsOpen(false);
    if (id.startsWith("ai-")) setAiOpen(true);
  }, []);

  const handleSection = useCallback((s: NavSection) => {
    setMoreOpen(false);
    if (s === "contacts") {
      setContactsOpen(true);
      return;
    }
    if (s === "ai") {
      setAiOpen(true);
      return;
    }
    setSection(s);
    if (s === "settings" || s === "admin" || s === "calls") {
      setMobileView("chat");
      if (s === "admin") setActiveChat(null);
    } else {
      setMobileView("list");
    }
  }, []);

  async function handleLogout() {
    try {
      await api.post("/api/auth/logout", {});
    } catch {
      /* cookie/session already invalid */
    }
    useSessionStore.getState().setUser(null);
    window.location.assign("/login");
  }

  const showMainOnMobile = mobileView === "chat" || (section !== "all" && section !== "private" && section !== "groups" && section !== "channels" && section !== "saved");
  const mobileNavVisible = mobileView === "list";

  return (
    <QueryClientProvider client={queryClient}>
      <PushNotificationsProvider>
      <div className="workspace-shell flex overflow-hidden bg-app text-main">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:absolute focus:start-3 focus:top-3 focus:z-[95] focus:rounded-lg focus:bg-accent focus:px-3 focus:py-2 focus:text-sm focus:text-white"
        >
          {t(locale, "skipToContent")}
        </a>

        {/* Desktop sidebar */}
        <aside className="hidden shrink-0 md:flex">
          <Sidebar section={section} onSection={handleSection} onLogout={handleLogout} connected={wsConnected} />
        </aside>

        {/* Chat list */}
        <div
          className={cn(
            "h-full w-full min-w-0 shrink-0 flex-col border-e border-app bg-app md:w-[320px] lg:w-[340px]",
            mobileView === "chat" ? "hidden md:flex" : "flex"
          )}
        >
          <ChatList
            section={section}
            activeChat={activeChat}
            onOpenChat={handleOpenChat}
            onNewContacts={() => setContactsOpen(true)}
            onOpenAdmin={() => handleSection("admin")}
          />
          {/* Spacer for mobile bottom nav */}
          {mobileNavVisible && <div className="mobile-bottom-nav h-[4.25rem] shrink-0 md:hidden" aria-hidden="true" />}
        </div>

        {/* Conversation / section content */}
        <main
          id="main-content"
          className={cn(
            "chat-canvas h-full min-w-0 flex-1 flex-col",
            mobileView === "list" && !showMainOnMobile ? "hidden md:flex" : "flex"
          )}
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
            <div className="flex h-full min-h-0 flex-col">
              <div className="flex items-center gap-2 border-b border-app px-3 py-2 md:hidden">
                <button
                  type="button"
                  onClick={() => {
                    setSection("all");
                    setMobileView("list");
                  }}
                  aria-label="Back"
                  className="rounded-lg p-2 text-secondary hover:bg-tertiary"
                >
                  <ArrowLeft className="h-5 w-5 rtl:rotate-180" />
                </button>
                <span className="text-sm font-semibold text-main">{t(locale, "settings")}</span>
              </div>
              <div className="min-h-0 flex-1 overflow-hidden">
                <SettingsPanel />
              </div>
            </div>
          ) : section === "admin" ? null : section === "calls" ? (
            <div className="flex h-full flex-col">
              <div className="flex items-center gap-2 border-b border-app px-3 py-2 md:hidden">
                <button
                  type="button"
                  onClick={() => {
                    setSection("all");
                    setMobileView("list");
                  }}
                  aria-label="Back"
                  className="rounded-lg p-2 text-secondary hover:bg-tertiary"
                >
                  <ArrowLeft className="h-5 w-5 rtl:rotate-180" />
                </button>
                <span className="text-sm font-semibold text-main">{t(locale, "calls")}</span>
              </div>
              <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
                <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-app bg-secondary text-secondary">
                  <PhoneOff className="h-7 w-7" aria-hidden="true" />
                </div>
                <h2 className="text-base font-semibold text-main">{t(locale, "calls")}</h2>
                <p className="max-w-sm text-sm text-secondary">{t(locale, "callsUnavailable")}</p>
              </div>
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

        {/* Mobile bottom navigation (primary sections) */}
        {mobileNavVisible && (
          <nav
            aria-label="Quick navigation"
            className="mobile-bottom-nav fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 border-t border-app bg-app/95 backdrop-blur md:hidden"
          >
            {MOBILE_NAV.map(({ key, icon: Icon, labelKey }) => {
              const active =
                key === "settings"
                  ? section === "settings"
                  : key === "all"
                    ? section === "all" && !activeChat
                    : false;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    if (key === "all") {
                      setSection("all");
                      setActiveChat(null);
                      setMobileView("list");
                    } else {
                      handleSection(key);
                    }
                  }}
                  aria-label={t(locale, labelKey)}
                  aria-current={active ? "page" : undefined}
                  title={t(locale, labelKey)}
                  className={cn(
                    "flex min-h-[3.75rem] flex-col items-center justify-center gap-0.5 px-1 text-[10px] font-medium transition-colors",
                    active ? "text-accent" : "text-secondary hover:text-main"
                  )}
                >
                  <Icon className="h-5 w-5" aria-hidden="true" />
                  <span className="max-w-full truncate">{t(locale, labelKey)}</span>
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => setMoreOpen(true)}
              aria-label="More"
              aria-haspopup="dialog"
              title="More"
              className="flex min-h-[3.75rem] flex-col items-center justify-center gap-0.5 px-1 text-[10px] font-medium text-secondary transition-colors hover:text-main"
            >
              <LayoutGrid className="h-5 w-5" aria-hidden="true" />
              <span>More</span>
            </button>
          </nav>
        )}

        {/* Mobile "More" sheet with the full section list */}
        <BottomSheet open={moreOpen} onClose={() => setMoreOpen(false)} title="Browse Nova">
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                { key: "all", icon: MessageSquare, labelKey: "allChats" },
                { key: "private", icon: User, labelKey: "privateMessages" },
                { key: "groups", icon: Users, labelKey: "groups" },
                { key: "channels", icon: Radio, labelKey: "channels" },
                { key: "saved", icon: Bookmark, labelKey: "saved" },
                { key: "contacts", icon: BookUser, labelKey: "contacts" },
                { key: "calls", icon: PhoneOff, labelKey: "calls" },
                { key: "ai", icon: Sparkles, labelKey: "aiAssistant" },
                { key: "settings", icon: SettingsIcon, labelKey: "settings" },
                ...(user?.role === "SUPER_ADMIN"
                  ? [{ key: "admin" as NavSection, icon: ShieldCheck, labelKey: "admin" as const }]
                  : []),
              ] as Array<{ key: NavSection; icon: React.ComponentType<{ className?: string }>; labelKey: Parameters<typeof t>[1] }>
            ).map(({ key, icon: Icon, labelKey }) => (
              <button
                key={key}
                type="button"
                onClick={() => handleSection(key)}
                className="nova-list-row min-h-[3rem] justify-start border border-app bg-secondary/60"
              >
                <Icon className="h-5 w-5 text-secondary" aria-hidden="true" />
                <span className="truncate text-sm text-main">{t(locale, labelKey)}</span>
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => {
              setMoreOpen(false);
              void handleLogout();
            }}
            className="nova-btn nova-btn-danger mt-3 w-full"
          >
            {t(locale, "logout")}
          </button>
        </BottomSheet>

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
      </PushNotificationsProvider>
    </QueryClientProvider>
  );
}
