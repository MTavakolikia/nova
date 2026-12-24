"use client";

import { Users, MessagesSquare, MessageCircle, Flag, Sparkles, Activity, ShieldCheck, HardDrive } from "lucide-react";
import { useAdminQuery } from "../hooks";
import {
  Panel,
  StatCard,
  RefreshButton,
  Loading,
  ErrorBanner,
  formatNumber,
  formatCost,
  formatDateTime,
} from "../shared";
import type { OverviewResponse } from "../types";

export function OverviewTab() {
  const { data, isLoading, error, isFetching, refetch } = useAdminQuery<OverviewResponse>(
    ["admin", "overview"],
    "/api/admin/overview"
  );

  if (isLoading) return <Loading label="Loading platform overview…" />;
  if (error || !data) {
    return <ErrorBanner message={error ? (error as Error).message : "Unable to load overview"} />;
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-secondary">Snapshot generated {formatDateTime(data.generatedAt)}</p>
        <RefreshButton onClick={() => void refetch()} busy={isFetching} />
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Users"
          value={formatNumber(data.users.active)}
          hint={`${formatNumber(data.users.total)} total · ${formatNumber(data.users.suspended)} suspended · ${formatNumber(data.users.deleted)} deleted`}
        />
        <StatCard
          label="Conversations"
          value={formatNumber(data.conversations.active)}
          hint={`${formatNumber(data.conversations.groups)} groups · ${formatNumber(data.conversations.channels)} channels`}
        />
        <StatCard
          label="Messages"
          value={formatNumber(data.messages.total)}
          hint={`${formatNumber(data.messages.last24h)} in last 24h · ${formatNumber(data.messages.deleted)} deleted`}
        />
        <StatCard
          label="Open reports"
          value={formatNumber(data.reports.open)}
          hint={`${formatNumber(data.reports.resolved)} resolved · ${formatNumber(data.reports.dismissed)} dismissed`}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Accounts & access" description="User lifecycle and authentication health">
          <div className="grid grid-cols-2 gap-3 text-sm">
            <Metric icon={<Users className="h-4 w-4" />} label="Active accounts" value={formatNumber(data.users.active)} />
            <Metric icon={<ShieldCheck className="h-4 w-4" />} label="Super admins" value={formatNumber(data.users.admins)} />
            <Metric icon={<Users className="h-4 w-4" />} label="New in 7 days" value={formatNumber(data.users.new7d)} />
            <Metric icon={<Activity className="h-4 w-4" />} label="Active sessions" value={formatNumber(data.sessions.active)} />
          </div>
        </Panel>

        <Panel title="Messaging" description="Conversation and message distribution">
          <div className="grid grid-cols-2 gap-3 text-sm">
            <Metric
              icon={<MessagesSquare className="h-4 w-4" />}
              label="Private chats"
              value={formatNumber(data.conversations.private)}
            />
            <Metric
              icon={<MessageCircle className="h-4 w-4" />}
              label="Saved messages"
              value={formatNumber(data.conversations.saved)}
            />
            <Metric
              icon={<MessageCircle className="h-4 w-4" />}
              label="Active messages"
              value={formatNumber(data.messages.active)}
            />
            <Metric
              icon={<MessagesSquare className="h-4 w-4" />}
              label="Deleted conversations"
              value={formatNumber(data.conversations.deleted)}
            />
          </div>
        </Panel>

        <Panel title="Moderation" description="Reports queue">
          <div className="grid grid-cols-3 gap-3 text-sm">
            <Metric icon={<Flag className="h-4 w-4 text-amber-500" />} label="Open" value={formatNumber(data.reports.open)} />
            <Metric icon={<Flag className="h-4 w-4 text-emerald-500" />} label="Resolved" value={formatNumber(data.reports.resolved)} />
            <Metric icon={<Flag className="h-4 w-4 text-secondary" />} label="Dismissed" value={formatNumber(data.reports.dismissed)} />
          </div>
        </Panel>

        <Panel title="AI usage" description="All providers combined">
          <div className="grid grid-cols-3 gap-3 text-sm">
            <Metric icon={<Sparkles className="h-4 w-4" />} label="Requests" value={formatNumber(data.ai.requests)} />
            <Metric icon={<Sparkles className="h-4 w-4" />} label="Tokens" value={formatNumber(data.ai.tokens)} />
            <Metric icon={<Sparkles className="h-4 w-4" />} label="Est. cost" value={formatCost(data.ai.costEstimate)} />
          </div>
        </Panel>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Audit & storage">
          <div className="grid grid-cols-2 gap-3 text-sm">
            <Metric
              icon={<ShieldCheck className="h-4 w-4" />}
              label="Audit events (24h)"
              value={`${formatNumber(data.audit.last24h)} / ${formatNumber(data.audit.total)}`}
            />
            <Metric
              icon={<HardDrive className="h-4 w-4" />}
              label="Stored files"
              value={`${formatNumber(data.files.total)} · ${formatBytes(data.files.bytes)}`}
            />
          </div>
        </Panel>

        <Panel title="System & realtime">
          <div className="grid grid-cols-2 gap-3 text-sm">
            <Metric
              icon={<Activity className="h-4 w-4" />}
              label="Uptime"
              value={formatUptime(data.system.uptimeSec)}
            />
            <Metric
              icon={<Activity className="h-4 w-4" />}
              label="Runtime"
              value={`v${data.system.version} · ${data.system.node}`}
            />
            <Metric
              icon={<Activity className="h-4 w-4" />}
              label="Realtime connections"
              value={data.realtime ? formatNumber(data.realtime.connections ?? 0) : "Unavailable"}
            />
            <Metric
              icon={<Activity className="h-4 w-4" />}
              label="Realtime users"
              value={data.realtime ? formatNumber(data.realtime.users ?? 0) : "Unavailable"}
            />
          </div>
        </Panel>
      </div>
    </div>
  );
}

function Metric({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div className="flex items-start gap-2 rounded-xl bg-tertiary p-3">
      <span className="mt-0.5 text-secondary">{icon}</span>
      <div className="min-w-0">
        <p className="text-[11px] uppercase tracking-wide text-secondary">{label}</p>
        <p className="truncate text-sm font-medium text-main">{value}</p>
      </div>
    </div>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function formatUptime(seconds: number): string {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}
