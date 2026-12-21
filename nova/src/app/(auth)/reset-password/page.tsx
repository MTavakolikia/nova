"use client";

import { FormEvent, Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AuthShell, Field, SubmitButton, FormError } from "@/features/auth/auth-shell";
import { api } from "@/lib/api";
import { useSessionStore } from "@/stores/session-store";
import { t } from "@/lib/i18n";

function ResetForm() {
  const router = useRouter();
  const params = useSearchParams();
  const locale = useSessionStore((s) => s.locale);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setPending(true);
    try {
      await api.post("/api/auth/reset-password", { token: params.get("token") ?? "", password });
      router.replace("/login");
    } catch (err) {
      setError(err instanceof Error ? err.message : t(locale, "errorGeneric"));
    } finally {
      setPending(false);
    }
  }

  return (
    <AuthShell title={t(locale, "resetPassword")}>
      <form onSubmit={onSubmit} className="space-y-4">
        <FormError error={error} />
        <Field label={t(locale, "password")} type="password" value={password} onChange={setPassword} autoComplete="new-password" />
        <SubmitButton label={t(locale, "resetPassword")} pending={pending} />
      </form>
    </AuthShell>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense>
      <ResetForm />
    </Suspense>
  );
}
