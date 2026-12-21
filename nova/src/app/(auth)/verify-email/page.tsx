"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { AuthShell } from "@/features/auth/auth-shell";
import { api } from "@/lib/api";
import { useSessionStore } from "@/stores/session-store";
import { t } from "@/lib/i18n";

function VerifyInner() {
  const params = useSearchParams();
  const locale = useSessionStore((s) => s.locale);
  const [status, setStatus] = useState<"pending" | "ok" | "invalid">("pending");

  useEffect(() => {
    const token = params.get("token");
    if (!token) {
      setStatus("invalid");
      return;
    }
    api
      .post<{ verified: boolean }>("/api/auth/verify-email", { token })
      .then((res) => setStatus(res.verified ? "ok" : "invalid"))
      .catch(() => setStatus("invalid"));
  }, [params]);

  return (
    <AuthShell title={t(locale, "verifyEmailTitle")}>
      {status === "pending" && <p className="text-sm text-secondary">…</p>}
      {status === "ok" && (
        <div className="space-y-3">
          <p className="text-sm text-emerald-600 dark:text-emerald-400">Your email has been verified.</p>
          <a href="/app" className="inline-block rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white">
            Go to Nova
          </a>
        </div>
      )}
      {status === "invalid" && (
        <div className="space-y-3">
          <p className="text-sm text-danger">This verification link is invalid or has expired.</p>
          <a href="/app" className="inline-block rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white">
            Go to Nova
          </a>
        </div>
      )}
    </AuthShell>
  );
}

export default function VerifyEmailPage() {
  return (
    <Suspense>
      <VerifyInner />
    </Suspense>
  );
}
