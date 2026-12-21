"use client";

import { FormEvent, useState } from "react";
import { AuthShell, Field, SubmitButton, FormError } from "@/features/auth/auth-shell";
import { api } from "@/lib/api";
import { useSessionStore } from "@/stores/session-store";
import { t } from "@/lib/i18n";

export default function ForgotPasswordPage() {
  const locale = useSessionStore((s) => s.locale);
  const [email, setEmail] = useState("");
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setPending(true);
    try {
      await api.post("/api/auth/forgot-password", { email });
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : t(locale, "errorGeneric"));
    } finally {
      setPending(false);
    }
  }

  return (
    <AuthShell title={t(locale, "resetPassword")}>
      {done ? (
        <p className="text-sm text-secondary">
          If an account exists for this address, a reset link has been sent. (Development: check the server log for the link.)
        </p>
      ) : (
        <form onSubmit={onSubmit} className="space-y-4">
          <FormError error={error} />
          <Field label={t(locale, "email")} type="email" value={email} onChange={setEmail} autoComplete="email" />
          <SubmitButton label={t(locale, "sendResetLink")} pending={pending} />
        </form>
      )}
      <div className="mt-4 text-sm">
        <a href="/login" className="text-accent hover:underline">{t(locale, "login")}</a>
      </div>
    </AuthShell>
  );
}
