"use client";

import { MessageSquare, User, Users, Radio, Bookmark, BookUser, Phone, Sparkles, Settings as SettingsIcon, ShieldCheck, Wifi, WifiOff, LogOut } from "lucide-react";
import { useSessionStore } from "@/stores/session-store";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { NavSection } from "./workspace";

const NAV: Array<{ key: NavSection; icon: React.ComponentType<{ className?: string }>; labelKey: Parameters<typeof t>[1] }> = [
  { key: "all", icon: MessageSquare, labelKey: "allChats" },
  { key: "private", icon: User, labelKey: "privateMessages" },
  { key: "groups", icon: Users, labelKey: "groups" },
  { key: "channels", icon: Radio, labelKey: "channels" },
  { key: "saved", icon: Bookmark, labelKey: "saved" },
  { key: "contacts", icon: BookUser, labelKey: "contacts" },
  { key: "calls", icon: Phone, labelKey: "calls" },
  { key: "ai", icon: Sparkles, labelKey: "aiAssistant" },
  { key: "settings", icon: SettingsIcon, labelKey: "settings" },
];

export function Sidebar({
  section,
  onSection,
  onLogout,
  connected,
}: {
  section: NavSection;
  onSection: (s: NavSection) => void;
  onLogout: () => void;
  connected: boolean;
}) {
  const locale = useSessionStore((s) => s.locale);
  const user = useSessionStore((s) => s.user);

  return (
    <nav
      className="flex h-full w-[72px] flex-col items-center gap-1 border-e border-app bg-secondary/80 py-3"
      aria-label="Main navigation"
    >
      <div className="mb-2 flex h-10 w-10 items-center justify-center rounded-xl bg-accent text-lg font-bold text-white shadow-sm">
        N
      </div>
      {NAV.map(({ key, icon: Icon, labelKey }) => {
        const active = section === key;
        return (
          <button
            key={key}
            type="button"
            title={t(locale, labelKey)}
            aria-label={t(locale, labelKey)}
            aria-current={active ? "page" : undefined}
            onClick={() => onSection(key)}
            className={cn(
              "relative flex h-11 w-11 items-center justify-center rounded-xl transition-colors",
              active
                ? "bg-accent text-white shadow-sm"
                : "text-secondary hover:bg-tertiary hover:text-main"
            )}
          >
            <Icon className="h-5 w-5" />
          </button>
        );
      })}
      {user?.role === "SUPER_ADMIN" && (
        <button
          type="button"
          title={t(locale, "admin")}
          aria-label={t(locale, "admin")}
          aria-current={section === "admin" ? "page" : undefined}
          onClick={() => onSection("admin")}
          className={cn(
            "flex h-11 w-11 items-center justify-center rounded-xl transition-colors",
            section === "admin"
              ? "bg-accent text-white shadow-sm"
              : "text-secondary hover:bg-tertiary hover:text-main"
          )}
        >
          <ShieldCheck className="h-5 w-5" />
        </button>
      )}
      <div className="mt-auto flex flex-col items-center gap-2">
        <span title={connected ? "Realtime connected" : "Realtime connecting…"}>
          {connected ? <Wifi className="h-4 w-4 text-emerald-500" /> : <WifiOff className="h-4 w-4 text-amber-500" />}
        </span>
        <div
          className="flex h-9 w-9 items-center justify-center rounded-full bg-gradient-to-br from-sky-500 to-indigo-500 text-xs font-semibold text-white"
          title={user?.username ?? ""}
        >
          {(user?.displayName ?? "?").slice(0, 2).toUpperCase()}
        </div>
        <button
          type="button"
          onClick={onLogout}
          title={t(locale, "logout")}
          aria-label={t(locale, "logout")}
          className="flex h-9 w-9 items-center justify-center rounded-xl text-secondary transition-colors hover:bg-tertiary hover:text-danger"
        >
          <LogOut className="h-4 w-4" />
        </button>
      </div>
    </nav>
  );
}
