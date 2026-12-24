"use client";

import { MessageSquare, ShieldCheck, Sparkles } from "lucide-react";
import { useSessionStore } from "@/stores/session-store";
import { t } from "@/lib/i18n";

/**
 * Auth shell with locale toggle and truthful product highlights.
 * Exactly one `h1` is rendered (the brand) so landmark semantics and tests
 * remain unambiguous at every viewport size.
 */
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
    <div
      className="landing-shell flex min-h-dvh flex-col items-center justify-center px-4 py-8 sm:py-10"
      dir={locale === "fa" ? "rtl" : "ltr"}
    >
      <div className="grid w-full max-w-5xl items-center gap-8 lg:grid-cols-[1.05fr_0.95fr] lg:gap-12">
        <div className="flex flex-col items-center text-center lg:items-start lg:text-start">
          <div className="mb-4 inline-flex items-center gap-3">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-accent text-2xl font-bold text-white shadow-nova">
              N
            </div>
            <h1 className="text-3xl font-semibold tracking-tight text-main">{t(locale, "appName")}</h1>
          </div>
          <p className="max-w-md text-base leading-relaxed text-secondary">{t(locale, "tagline")}</p>
          <ul className="mt-7 hidden space-y-3 text-start text-sm text-secondary lg:block">
            <li className="flex items-center gap-3">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent">
                <MessageSquare className="h-4 w-4" />
              </span>
              Private chats, groups and channels in real time
            </li>
            <li className="flex items-center gap-3">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent">
                <Sparkles className="h-4 w-4" />
              </span>
              AI assistance only with explicit consent and server-side authorization
            </li>
            <li className="flex items-center gap-3">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent">
                <ShieldCheck className="h-4 w-4" />
              </span>
              2FA, session management, rate limits and audited admin controls
            </li>
          </ul>
        </div>

        <div className="w-full">
          <div className="surface-elevated rounded-2xl border border-app bg-app p-6 sm:p-7">
            <h2 className="text-xl font-semibold tracking-tight text-main">{title}</h2>
            {subtitle ? <p className="mt-1 text-sm text-secondary">{subtitle}</p> : null}
            <div className="mt-5">{children}</div>
          </div>
          <div className="mt-4 flex items-center justify-center gap-2 text-sm">
            <button
              type="button"
              onClick={() => useSessionStore.getState().setLocale(locale === "en" ? "fa" : "en")}
              className="rounded-lg px-2 py-1 text-secondary transition-colors hover:bg-tertiary hover:text-main"
            >
              {locale === "en" ? "فارسی" : "English"}
            </button>
          </div>
          <p className="mt-2 text-center text-[11px] leading-relaxed text-secondary">
            {t(locale, "e2eeUnavailable")}
          </p>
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
  placeholder,
}: {
  label: string;
  type: string;
  value: string;
  onChange: (v: string) => void;
  required?: boolean;
  autoComplete?: string;
  placeholder?: string;
}) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-sm font-medium text-secondary">{label}</span>
      <input
        type={type}
        value={value}
        required={required}
        autoComplete={autoComplete}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-xl border border-app bg-secondary px-3.5 py-2.5 text-sm text-main outline-none transition-colors focus:border-accent focus:bg-app focus:ring-2 focus:ring-accent/20"
      />
    </label>
  );
}

export function SubmitButton({ label, pending }: { label: string; pending: boolean }) {
  return (
    <button
      type="submit"
      disabled={pending}
      className="w-full rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-opacity hover:opacity-90 disabled:opacity-50"
    >
      {pending ? "…" : label}
    </button>
  );
}

export function FormError({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <div role="alert" className="rounded-xl border border-danger/20 bg-danger/10 px-3 py-2 text-sm text-danger">
      {error}
    </div>
  );
}
