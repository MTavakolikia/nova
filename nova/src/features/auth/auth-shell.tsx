"use client";

import { useState } from "react";
import { useSessionStore } from "@/stores/session-store";
import { t } from "@/lib/i18n";

/** Auth shell with locale toggle. */
export function AuthShell({
  children,
  title,
  subtitle,
}: {
  children: React.ReactNode;
  title: string;
  subtitle?: string;
}) {
  const locale = useSessionStore((s) => s.locale);

  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-secondary px-4" dir={locale === "fa" ? "rtl" : "ltr"}>
      <div className="w-full max-w-md">
        <div className="mb-8 text-center">
          <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-accent text-2xl font-bold text-white">
            N
          </div>
          <h1 className="text-2xl font-semibold text-main">{t(locale, "appName")}</h1>
          <p className="mt-1 text-sm text-secondary">{t(locale, "tagline")}</p>
        </div>
        <div className="rounded-2xl bg-app p-6 shadow-lg border border-app">
          <h2 className="text-lg font-semibold text-main">{title}</h2>
          {subtitle ? <p className="mt-1 text-sm text-secondary">{subtitle}</p> : null}
          <div className="mt-5">{children}</div>
        </div>
        <div className="mt-4 flex items-center justify-center gap-2 text-sm">
          <button
            type="button"
            onClick={() => useSessionStore.getState().setLocale(locale === "en" ? "fa" : "en")}
            className="text-secondary hover:text-main transition-colors"
          >
            {locale === "en" ? "فارسی" : "English"}
          </button>
        </div>
      </div>
    </div>
  );
}

export function Field({
  label,
  type,
  value,
  onChange,
  required = true,
  autoComplete,
}: {
  label: string;
  type: string;
  value: string;
  onChange: (v: string) => void;
  required?: boolean;
  autoComplete?: string;
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium text-secondary">{label}</span>
      <input
        type={type}
        value={value}
        required={required}
        autoComplete={autoComplete}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-lg border border-app bg-secondary px-3 py-2 text-sm text-main outline-none focus:border-accent focus:ring-2 focus:ring-accent/20"
      />
    </label>
  );
}

export function SubmitButton({ label, pending }: { label: string; pending: boolean }) {
  return (
    <button
      type="submit"
      disabled={pending}
      className="w-full rounded-lg bg-accent px-4 py-2.5 text-sm font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
    >
      {pending ? "…" : label}
    </button>
  );
}

export function FormError({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <div role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950/50 dark:text-red-300">
      {error}
    </div>
  );
}
