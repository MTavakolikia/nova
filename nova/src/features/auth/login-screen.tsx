"use client";

import { FormEvent, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { AuthShell, Field, SubmitButton, FormError } from "@/features/auth/auth-shell";
import { api } from "@/lib/api";
import { useSessionStore, applyTheme, type CurrentUser } from "@/stores/session-store";
import { t } from "@/lib/i18n";

/** Login screen shared by "/" (anonymous) and "/login". */
export function LoginScreen({ onAuthed }: { onAuthed?: () => void }) {
  const router = useRouter();
  const locale = useSessionStore((s) => s.locale);
  const setLocale = useSessionStore((s) => s.setLocale);
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [totp, setTotp] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    const match = document.cookie.match(/(?:^|; )nova_locale=(en|fa)/);
    if (match) setLocale(match[1] as "en" | "fa");
    const themeMatch = document.cookie.match(/(?:^|; )nova_theme=(light|dark|system)/);
    if (themeMatch) applyTheme(themeMatch[1] as "light" | "dark" | "system");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setPending(true);
    try {
      const payload: Record<string, string> = { identifier, password };
      if (totp) payload.totp = totp;
      const res = await api.post<{ user: CurrentUser }>("/api/auth/login", payload);
      useSessionStore.getState().setUser(res.user);
      const rawNext = new URLSearchParams(window.location.search).get("next");
      const safeNext = rawNext && rawNext.startsWith("/") && !rawNext.startsWith("//") ? rawNext : null;
      if (safeNext) {
        window.location.assign(safeNext);
      } else if (onAuthed) {
        onAuthed();
        // Full reload so the server component re-renders "/" with the workspace.
        window.location.assign("/");
      } else {
        router.replace("/app");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t(locale, "errorGeneric"));
    } finally {
      setPending(false);
    }
  }

  return (
    <AuthShell title={t(locale, "loginTitle")} subtitle={t(locale, "loginSubtitle")}>
      <form onSubmit={onSubmit} className="space-y-4">
        <FormError error={error} />
        <Field label={t(locale, "identifier")} type="text" value={identifier} onChange={setIdentifier} autoComplete="username" />
        <Field label={t(locale, "password")} type="password" value={password} onChange={setPassword} autoComplete="current-password" />
        <Field label={t(locale, "twoFactorCode")} type="text" value={totp} onChange={setTotp} required={false} />
        <SubmitButton label={t(locale, "login")} pending={pending} />
      </form>
      <div className="mt-4 flex items-center justify-between text-sm">
        <a href="/forgot-password" className="text-accent hover:underline">{t(locale, "forgotPassword")}</a>
        <span className="text-secondary">
          {t(locale, "noAccount")} <a href="/register" className="text-accent hover:underline">{t(locale, "register")}</a>
        </span>
      </div>
    </AuthShell>
  );
}
