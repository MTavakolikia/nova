"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { Loader2, Users } from "lucide-react";
import { api, ApiClientError } from "@/lib/api";
import { useSessionStore } from "@/stores/session-store";
import { t } from "@/lib/i18n";

export default function JoinPage() {
  const params = useParams<{ token: string }>();
  const locale = useSessionStore((s) => s.locale);
  const token = Array.isArray(params.token) ? params.token[0] : params.token;
  const [error, setError] = useState<string | null>(null);
  const [redirecting, setRedirecting] = useState(false);

  useEffect(() => {
    if (!token) {
      setError(t(locale, "inviteInvalid"));
      return;
    }
    let cancelled = false;
    api
      .post<{ conversationId: string }>("/api/join", { token })
      .then((res) => {
        if (cancelled) return;
        window.location.assign(`/app?chat=${encodeURIComponent(res.conversationId)}`);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof ApiClientError && err.status === 401) {
          setRedirecting(true);
          const next = `/join/${encodeURIComponent(token)}`;
          window.location.assign(`/login?next=${encodeURIComponent(next)}`);
          return;
        }
        setError(t(locale, "inviteInvalid"));
      });
    return () => {
      cancelled = true;
    };
  }, [token, locale]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-secondary px-4">
      <div className="w-full max-w-sm rounded-2xl border border-app bg-app p-6 text-center shadow-lg">
        <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-accent text-white">
          <Users className="h-6 w-6" />
        </div>
        <h1 className="text-lg font-semibold text-main">{t(locale, "joinTitle")}</h1>
        {redirecting ? (
          <p className="mt-3 text-sm text-secondary">{t(locale, "continueToLogin")}…</p>
        ) : error ? (
          <>
            <p role="alert" className="mt-3 text-sm text-danger">{error}</p>
            <a href="/app" className="mt-4 inline-block rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white">
              {t(locale, "appName")}
            </a>
          </>
        ) : (
          <p className="mt-3 flex items-center justify-center gap-2 text-sm text-secondary">
            <Loader2 className="h-4 w-4 animate-spin" /> {t(locale, "joining")}
          </p>
        )}
      </div>
    </div>
  );
}
