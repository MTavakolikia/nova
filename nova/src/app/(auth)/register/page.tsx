"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";
import { AuthShell, Field, SubmitButton, FormError } from "@/features/auth/auth-shell";
import { api } from "@/lib/api";
import { useSessionStore, type CurrentUser } from "@/stores/session-store";
import { t } from "@/lib/i18n";

export default function RegisterPage() {
  const router = useRouter();
  const locale = useSessionStore((s) => s.locale);
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setPending(true);
    try {
      const res = await api.post<{ user: CurrentUser; needsEmailVerification: boolean }>(
        "/api/auth/register",
        { email, username, displayName, password }
      );
      useSessionStore.getState().setUser(res.user);
      router.replace("/app");
    } catch (err) {
      setError(err instanceof Error ? err.message : t(locale, "errorGeneric"));
    } finally {
      setPending(false);
    }
  }

  return (
    <AuthShell title={t(locale, "registerTitle")} subtitle={t(locale, "registerSubtitle")}>
      <form onSubmit={onSubmit} className="space-y-4">
        <FormError error={error} />
        <Field label={t(locale, "displayName")} type="text" value={displayName} onChange={setDisplayName} autoComplete="name" />
        <Field label={t(locale, "email")} type="email" value={email} onChange={setEmail} autoComplete="email" />
        <Field label={t(locale, "username")} type="text" value={username} onChange={setUsername} autoComplete="username" />
        <Field
          label={`${t(locale, "password")} (10+ chars, Aa, 0-9)`}
          type="password"
          value={password}
          onChange={setPassword}
          autoComplete="new-password"
        />
        <SubmitButton label={t(locale, "register")} pending={pending} />
        <p className="text-xs text-secondary">
          A verification link will be emailed to you. In this development deployment it appears in the server log.
        </p>
      </form>
      <div className="mt-4 text-sm text-secondary">
        {t(locale, "haveAccount")} <a href="/login" className="text-accent hover:underline">{t(locale, "login")}</a>
      </div>
    </AuthShell>
  );
}
