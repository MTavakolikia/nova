"use client";

import { useState } from "react";
import { RefreshCw, Sparkles } from "lucide-react";
import { useAdminQuery, errorMessage } from "../hooks";
import {
  Badge,
  ErrorBanner,
  Loading,
  Panel,
  StatCard,
  TableWrap,
  Td,
  Th,
  secondaryButtonClass,
  formatCost,
  formatDateTime,
  formatNumber,
} from "../shared";
import type { AiStatsResponse } from "../types";

export function AiTab() {
  const [days, setDays] = useState(30);
  const { data, isLoading, error, isFetching, refetch } = useAdminQuery<AiStatsResponse>(
    ["admin", "ai", String(days)],
    `/api/admin/ai?days=${days}`
  );

  return (
    <div className="space-y-4">
      <Panel
        title="AI & system usage"
        description="Provider consumption, cost estimates and tool execution health across all users."
        actions={
          <>
            <select
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
              aria-label="Time range"
              className="rounded-lg border border-app bg-tertiary px-3 py-2 text-sm text-main"
            >
              <option value={7}>Last 7 days</option>
              <option value={30}>Last 30 days</option>
              <option value={90}>Last 90 days</option>
            </select>
            <button
              type="button"
              className={secondaryButtonClass}
              onClick={() => void refetch()}
              disabled={isFetching}
              aria-label="Refresh AI stats"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} /> Refresh
            </button>
          </>
        }
      >
        <ErrorBanner message={error ? errorMessage(error) : null} />
        {isLoading || !data ? (
          <Loading label="Loading AI usage…" />
        ) : (
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <StatCard
                label="Requests"
                value={formatNumber(data.totals.requests)}
                hint={`Last ${data.days} days`}
              />
              <StatCard
                label="Tokens"
                value={formatNumber(data.totals.tokens)}
                hint={`${formatNumber(data.totals.tokensIn)} in · ${formatNumber(data.totals.tokensOut)} out`}
              />
              <StatCard
                label="Estimated cost"
                value={formatCost(data.totals.costEstimate)}
                hint="Based on configured model pricing"
              />
              <StatCard
                label="AI conversations"
                value={formatNumber(data.conversations)}
                hint="Created in selected range"
              />
            </div>

            <div className="grid gap-4 xl:grid-cols-2">
              <Panel title="By provider">
                {data.byProvider.length === 0 ? (
                  <Empty label="No provider usage in this range." />
                ) : (
                  <TableWrap>
                    <thead>
                      <tr>
                        <Th>Provider</Th>
                        <Th>Requests</Th>
                        <Th>Tokens</Th>
                        <Th>Est. cost</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.byProvider.map((p) => (
                        <tr key={p.provider}>
                          <Td>{p.provider}</Td>
                          <Td>{formatNumber(p.requests)}</Td>
                          <Td>{formatNumber(p.tokensIn + p.tokensOut)}</Td>
                          <Td>{formatCost(p.costEstimate)}</Td>
                        </tr>
                      ))}
                    </tbody>
                  </TableWrap>
                )}
              </Panel>

              <Panel title="By purpose">
                {data.byPurpose.length === 0 ? (
                  <Empty label="No usage by purpose in this range." />
                ) : (
                  <TableWrap>
                    <thead>
                      <tr>
                        <Th>Purpose</Th>
                        <Th>Requests</Th>
                        <Th>Tokens</Th>
                        <Th>Est. cost</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.byPurpose.map((p) => (
                        <tr key={p.purpose}>
                          <Td>{p.purpose}</Td>
                          <Td>{formatNumber(p.requests)}</Td>
                          <Td>{formatNumber(p.tokensIn + p.tokensOut)}</Td>
                          <Td>{formatCost(p.costEstimate)}</Td>
                        </tr>
                      ))}
                    </tbody>
                  </TableWrap>
                )}
              </Panel>
            </div>

            <Panel title="By model">
              {data.byModel.length === 0 ? (
                <Empty label="No model usage in this range." />
              ) : (
                <TableWrap>
                  <thead>
                    <tr>
                      <Th>Model</Th>
                      <Th>Provider</Th>
                      <Th>Requests</Th>
                      <Th>Tokens in</Th>
                      <Th>Tokens out</Th>
                      <Th>Est. cost</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.byModel.map((m) => (
                      <tr key={`${m.provider}:${m.model}`}>
                        <Td>{m.model}</Td>
                        <Td>{m.provider}</Td>
                        <Td>{formatNumber(m.requests)}</Td>
                        <Td>{formatNumber(m.tokensIn)}</Td>
                        <Td>{formatNumber(m.tokensOut)}</Td>
                        <Td>{formatCost(m.costEstimate)}</Td>
                      </tr>
                    ))}
                  </tbody>
                </TableWrap>
              )}
            </Panel>

            <Panel title="Daily usage">
              {data.daily.length === 0 ? (
                <Empty label="No daily usage in this range." />
              ) : (
                <TableWrap>
                  <thead>
                    <tr>
                      <Th>Date</Th>
                      <Th>Requests</Th>
                      <Th>Tokens in</Th>
                      <Th>Tokens out</Th>
                      <Th>Est. cost</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.daily.map((d) => (
                      <tr key={d.date}>
                        <Td>{d.date}</Td>
                        <Td>{formatNumber(d.requests)}</Td>
                        <Td>{formatNumber(d.tokensIn)}</Td>
                        <Td>{formatNumber(d.tokensOut)}</Td>
                        <Td>{formatCost(d.costEstimate)}</Td>
                      </tr>
                    ))}
                  </tbody>
                </TableWrap>
              )}
            </Panel>

            <Panel
              title="Tool executions"
              description={
                data.executions.byStatus.length > 0
                  ? data.executions.byStatus.map((s) => `${s.status}: ${s.count}`).join(" · ")
                  : "No tool executions in this range."
              }
            >
              {data.executions.recent.length === 0 ? (
                <Empty label="No recent tool executions." />
              ) : (
                <TableWrap>
                  <thead>
                    <tr>
                      <Th>Tool</Th>
                      <Th>User</Th>
                      <Th>Status</Th>
                      <Th>Duration</Th>
                      <Th>When</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.executions.recent.map((ex) => (
                      <tr key={ex.id}>
                        <Td>
                          <span className="inline-flex items-center gap-1 font-mono text-xs">
                            <Sparkles className="h-3 w-3 text-secondary" /> {ex.toolName}
                          </span>
                          {ex.error && <p className="mt-1 max-w-[240px] text-[11px] text-danger">{ex.error}</p>}
                        </Td>
                        <Td className="text-xs">
                          {ex.user ? `${ex.user.displayName} (@${ex.user.username})` : "System"}
                        </Td>
                        <Td>
                          <Badge
                            tone={
                              ex.status === "SUCCESS" || ex.status === "COMPLETED"
                                ? "success"
                                : ex.status === "FAILED" || ex.status === "ERROR"
                                  ? "danger"
                                  : "neutral"
                            }
                          >
                            {ex.status}
                          </Badge>
                        </Td>
                        <Td className="whitespace-nowrap text-xs text-secondary">
                          {ex.durationMs != null ? `${formatNumber(ex.durationMs)} ms` : "—"}
                        </Td>
                        <Td className="whitespace-nowrap text-xs text-secondary">
                          {formatDateTime(ex.createdAt)}
                        </Td>
                      </tr>
                    ))}
                  </tbody>
                </TableWrap>
              )}
            </Panel>
          </div>
        )}
      </Panel>
    </div>
  );
}

function Empty({ label }: { label: string }) {
  return <p className="py-6 text-center text-sm text-secondary">{label}</p>;
}
