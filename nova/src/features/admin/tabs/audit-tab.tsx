"use client";

import { useMemo, useState } from "react";
import { RefreshCw } from "lucide-react";
import { useAdminQuery, useDebouncedValue, errorMessage } from "../hooks";
import {
  ErrorBanner,
  Loading,
  Pagination,
  Panel,
  TableWrap,
  Td,
  Th,
  inputClass,
  secondaryButtonClass,
  formatDateTime,
} from "../shared";
import type { AdminAuditLog } from "../types";

interface AuditResponse {
  logs: AdminAuditLog[];
  total: number;
  page: number;
  limit: number;
  pages: number;
}

export function AuditTab() {
  const [q, setQ] = useState("");
  const [action, setAction] = useState("");
  const [userId, setUserId] = useState("");
  const [page, setPage] = useState(1);
  const debouncedQ = useDebouncedValue(q);

  const query = useMemo(() => {
    const params = new URLSearchParams();
    params.set("page", String(page));
    params.set("limit", "25");
    if (debouncedQ.trim()) params.set("q", debouncedQ.trim());
    if (action.trim()) params.set("action", action.trim());
    if (userId.trim()) params.set("userId", userId.trim());
    return params.toString();
  }, [page, debouncedQ, action, userId]);

  const { data, isLoading, error, isFetching, refetch } = useAdminQuery<AuditResponse>(
    ["admin", "audit", query],
    `/api/admin/audit?${query}`
  );

  const logs = data?.logs ?? [];

  return (
    <Panel
      title="Audit log"
      description="Immutable trail of administrative and security-sensitive events."
      actions={
        <button
          type="button"
          className={secondaryButtonClass}
          onClick={() => void refetch()}
          disabled={isFetching}
          aria-label="Refresh audit log"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} /> Refresh
        </button>
      }
    >
      <ErrorBanner message={error ? errorMessage(error) : null} />
      <div className="mb-3 flex flex-wrap gap-2">
        <input
          type="search"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
          placeholder="Search action, target, IP or actor…"
          aria-label="Search audit log"
          className={`${inputClass} max-w-xs flex-1`}
        />
        <input
          value={action}
          onChange={(e) => {
            setAction(e.target.value);
            setPage(1);
          }}
          placeholder="Exact action (e.g. ADMIN_USER_UPDATED)"
          aria-label="Filter by action"
          className={`${inputClass} w-64`}
        />
        <input
          value={userId}
          onChange={(e) => {
            setUserId(e.target.value);
            setPage(1);
          }}
          placeholder="Actor user ID"
          aria-label="Filter by actor user ID"
          className={`${inputClass} w-48`}
        />
      </div>

      {isLoading ? (
        <Loading label="Loading audit log…" />
      ) : logs.length === 0 ? (
        <p className="py-8 text-center text-sm text-secondary">No audit events match these filters.</p>
      ) : (
        <>
          <TableWrap>
            <thead>
              <tr>
                <Th>When</Th>
                <Th>Actor</Th>
                <Th>Action</Th>
                <Th>Target</Th>
                <Th>IP / Client</Th>
                <Th>Details</Th>
              </tr>
            </thead>
            <tbody>
              {logs.map((log) => (
                <tr key={log.id}>
                  <Td className="whitespace-nowrap text-xs text-secondary">{formatDateTime(log.createdAt)}</Td>
                  <Td>
                    {log.user ? (
                      <div className="text-xs">
                        <p className="font-medium text-main">{log.user.displayName}</p>
                        <p className="text-secondary">@{log.user.username}</p>
                      </div>
                    ) : (
                      <span className="text-xs text-secondary">System</span>
                    )}
                  </Td>
                  <Td>
                    <span className="inline-flex rounded-md bg-tertiary px-2 py-0.5 font-mono text-[11px] text-main">
                      {log.action}
                    </span>
                  </Td>
                  <Td className="text-xs text-secondary">
                    {log.targetType ? (
                      <>
                        <span className="text-main">{log.targetType}</span>
                        {log.targetId ? <span className="block break-all">{log.targetId}</span> : null}
                      </>
                    ) : (
                      "—"
                    )}
                  </Td>
                  <Td className="text-xs text-secondary">
                    <p className="text-main">{log.ip || "—"}</p>
                    {log.userAgent && (
                      <p className="max-w-[180px] truncate" title={log.userAgent}>
                        {log.userAgent}
                      </p>
                    )}
                  </Td>
                  <Td>
                    {Object.keys(log.meta ?? {}).length > 0 ? (
                      <details>
                        <summary className="cursor-pointer text-xs text-accent">View</summary>
                        <pre className="nova-scroll mt-1 max-w-[260px] overflow-auto rounded-lg bg-tertiary p-2 text-[10px] text-secondary">
                          {JSON.stringify(log.meta, null, 2)}
                        </pre>
                      </details>
                    ) : (
                      <span className="text-xs text-secondary">—</span>
                    )}
                  </Td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
          <Pagination page={data?.page ?? 1} pages={data?.pages ?? 1} total={data?.total ?? 0} onPage={setPage} />
        </>
      )}
    </Panel>
  );
}
