"use client";

import { useState } from "react";
import {
  ArrowLeft,
  Flag,
  Gauge,
  MessageSquare,
  MessagesSquare,
  ScrollText,
  ShieldCheck,
  Sparkles,
  Users,
} from "lucide-react";
import { useSessionStore } from "@/stores/session-store";
import { cn } from "@/lib/utils";
import { OverviewTab } from "./tabs/overview-tab";
import { UsersTab } from "./tabs/users-tab";
import { ConversationsTab } from "./tabs/conversations-tab";
import { MessagesTab } from "./tabs/messages-tab";
import { ReportsTab } from "./tabs/reports-tab";
import { AuditTab } from "./tabs/audit-tab";
import { AiTab } from "./tabs/ai-tab";

type AdminTab = "overview" | "users" | "conversations" | "messages" | "reports" | "audit" | "ai";

const TABS: Array<{ key: AdminTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { key: "overview", label: "Overview", icon: Gauge },
  { key: "users", label: "Users", icon: Users },
  { key: "conversations", label: "Conversations", icon: MessagesSquare },
  { key: "messages", label: "Messages", icon: MessageSquare },
  { key: "reports", label: "Reports", icon: Flag },
  { key: "audit", label: "Audit", icon: ScrollText },
  { key: "ai", label: "AI & System", icon: Sparkles },
];

export function AdminPanel({ onBack }: { onBack: () => void }) {
  const role = useSessionStore((s) => s.user?.role);
  const [tab, setTab] = useState<AdminTab>("overview");

  if (role !== "SUPER_ADMIN") {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <ShieldCheck className="h-10 w-10 text-secondary" />
        <h1 className="text-lg font-semibold text-main">Access denied</h1>
        <p className="max-w-sm text-sm text-secondary">
          The admin console is only available to super administrators.
        </p>
        <button
          type="button"
          onClick={onBack}
          className="rounded-lg bg-secondary px-3 py-1.5 text-sm text-main hover:bg-tertiary"
        >
          Back to chats
        </button>
      </div>
    );
  }

  return (
    <div className="nova-scroll h-full overflow-y-auto">
      <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
        <header className="mb-5 flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-accent/10 text-accent">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-xl font-semibold text-main">Admin console</h1>
              <p className="text-sm text-secondary">
                Monitor Nova, moderate content and manage accounts. All actions are audited.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 rounded-lg bg-secondary px-3 py-1.5 text-sm text-main hover:bg-tertiary"
          >
            <ArrowLeft className="h-4 w-4" /> Back to chats
          </button>
        </header>

        <div className="mb-6 flex flex-wrap gap-2" role="tablist" aria-label="Admin sections">
          {TABS.map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              onClick={() => setTab(key)}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-sm transition-colors",
                tab === key
                  ? "bg-accent text-white"
                  : "bg-secondary text-main hover:bg-tertiary"
              )}
            >
              <Icon className="h-4 w-4" /> {label}
            </button>
          ))}
        </div>

        {tab === "overview" && <OverviewTab />}
        {tab === "users" && <UsersTab />}
        {tab === "conversations" && <ConversationsTab />}
        {tab === "messages" && <MessagesTab />}
        {tab === "reports" && <ReportsTab />}
        {tab === "audit" && <AuditTab />}
        {tab === "ai" && <AiTab />}
      </div>
    </div>
  );
}
