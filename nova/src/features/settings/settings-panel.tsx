"use client";

import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2, Monitor, Moon, Sun, ShieldCheck, Download, Trash2 } from "lucide-react";
import { api } from "@/lib/api";
import { useSessionStore, type CurrentUser } from "@/stores/session-store";
import { t, LOCALES } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useAiModels } from "@/hooks/use-app-data";

type Tab = "profile" | "privacy" | "security" | "appearance" | "notifications" | "ai";

interface SessionRow {
  id: string;
  deviceName: string;
  ip: string;
  createdAt: string;
  lastActiveAt: string;
  current: boolean;
}

export function SettingsPanel() {
  const locale = useSessionStore((s) => s.locale);
  const user = useSessionStore((s) => s.user);
  const [tab, setTab] = useState<Tab>("profile");

  const tabs: Array<{ key: Tab; label: string }> = [
    { key: "profile", label: t(locale, "profile") },
    { key: "privacy", label: t(locale, "privacy") },
    { key: "security", label: t(locale, "security") },
    { key: "appearance", label: t(locale, "appearance") },
    { key: "notifications", label: t(locale, "notifications") },
    { key: "ai", label: t(locale, "aiSettings") },
  ];

  return (
    <div className="nova-scroll h-full overflow-y-auto">
      <div className="mx-auto max-w-2xl px-6 py-6">
        <h1 className="mb-1 text-xl font-semibold text-main">{t(locale, "settings")}</h1>
        <p className="mb-5 text-sm text-secondary">@{user?.username}</p>
        <div className="mb-6 flex flex-wrap gap-2">
          {tabs.map((x) => (
            <button
              key={x.key}
              type="button"
              onClick={() => setTab(x.key)}
              className={cn("rounded-full px-4 py-1.5 text-sm", tab === x.key ? "bg-accent text-white" : "bg-secondary text-main hover:bg-tertiary")}
            >
              {x.label}
            </button>
          ))}
        </div>
        {tab === "profile" && <ProfileTab />}
        {tab === "privacy" && <PrivacyTab />}
        {tab === "security" && <SecurityTab />}
        {tab === "appearance" && <AppearanceTab />}
        {tab === "notifications" && <NotificationsTab />}
        {tab === "ai" && <AiTab />}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Profile
// ---------------------------------------------------------------------------

function ProfileTab() {
  const locale = useSessionStore((s) => s.locale);
  const user = useSessionStore((s) => s.user);
  const queryClient = useQueryClient();
  const [displayName, setDisplayName] = useState(user?.displayName ?? "");
  const [username, setUsername] = useState(user?.username ?? "");
  const [bio, setBio] = useState(user?.bio ?? "");
  const [statusText, setStatusText] = useState(user?.statusText ?? "");
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function save() {
    setPending(true);
    setError(null);
    try {
      await api.patch("/api/auth/me", { displayName, username, bio, statusText });
      queryClient.invalidateQueries({ queryKey: ["me"] });
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (err) {
      setError(err instanceof Error ? err.message : t(locale, "errorGeneric"));
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="space-y-4">
      <LabeledInput label={t(locale, "displayName")} value={displayName} onChange={setDisplayName} />
      <LabeledInput label={t(locale, "username")} value={username} onChange={setUsername} />
      <LabeledInput label={t(locale, "bio")} value={bio} onChange={setBio} />
      <LabeledInput label={t(locale, "status")} value={statusText} onChange={setStatusText} />
      {error && <p className="text-sm text-danger">{error}</p>}
      <button
        type="button"
        onClick={save}
        disabled={pending}
        className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
      >
        {pending ? "…" : saved ? t(locale, "savedOk") : t(locale, "save")}
      </button>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Privacy
// ---------------------------------------------------------------------------

function PrivacyTab() {
  const locale = useSessionStore((s) => s.locale);
  const user = useSessionStore((s) => s.user);
  const [privacy, setPrivacy] = useState<Record<string, string | boolean>>({
    lastSeen: "everyone",
    onlineStatus: "everyone",
    profilePhoto: "everyone",
    readReceipts: true,
  });
  const [saved, setSaved] = useState(false);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (user?.privacy) setPrivacy({ ...privacy, ...user.privacy });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  async function save(patch: Record<string, string | boolean>) {
    setPending(true);
    setPrivacy((p) => ({ ...p, ...patch }));
    await api.patch("/api/settings", { privacy: patch }).catch(() => {});
    setPending(false);
    setSaved(true);
    setTimeout(() => setSaved(false), 1500);
  }

  return (
    <section className="space-y-5">
      <SelectRow
        label={t(locale, "lastSeenVisibility")}
        value={String(privacy.lastSeen)}
        options={["everyone", "contacts", "nobody"]}
        onChange={(v) => save({ lastSeen: v })}
      />
      <SelectRow
        label={t(locale, "profilePhotoVisibility")}
        value={String(privacy.profilePhoto)}
        options={["everyone", "contacts", "nobody"]}
        onChange={(v) => save({ profilePhoto: v })}
      />
      <ToggleRow
        label={t(locale, "readReceipts")}
        checked={privacy.readReceipts !== false}
        onChange={(v) => save({ readReceipts: v })}
      />
      <p className="rounded-lg bg-secondary px-3 py-2 text-xs text-secondary">
        🔒 {t(locale, "e2eeUnavailable")}
      </p>
      <button
        type="button"
        disabled={pending}
        onClick={async () => {
          const res = await api.post("/api/settings", { format: "json" });
          const blob = new Blob([JSON.stringify(res, null, 2)], { type: "application/json" });
          const a = document.createElement("a");
          a.href = URL.createObjectURL(blob);
          a.download = "nova-data-export.json";
          a.click();
        }}
        className="flex items-center gap-2 rounded-lg bg-secondary px-4 py-2 text-sm text-main hover:bg-tertiary"
      >
        <Download className="h-4 w-4" /> {t(locale, "exportData")}
      </button>
      {saved && <p className="text-xs text-emerald-600 dark:text-emerald-400">{t(locale, "saved")}</p>}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Security (sessions + 2FA + account deletion)
// ---------------------------------------------------------------------------

function SecurityTab() {
  const locale = useSessionStore((s) => s.locale);
  const queryClient = useQueryClient();
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [twoFa, setTwoFa] = useState<{ enabled: boolean; secret?: string; uri?: string; recoveryCodes?: string[] }>({ enabled: false });
  const [totp, setTotp] = useState("");
  const [deleteConfirm, setDeleteConfirm] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);

  const loadSessions = () => api.get<{ sessions: SessionRow[] }>("/api/auth/sessions").then((r) => setSessions(r.sessions));

  useEffect(() => {
    loadSessions().catch(() => {});
    api.get<{ enabled: boolean }>("/api/auth/2fa").then((r) => setTwoFa((s) => ({ ...s, enabled: r.enabled }))).catch(() => {});
  }, []);

  async function revoke(id: string) {
    await api.post("/api/auth/sessions", { sessionId: id });
    await loadSessions();
  }

  async function revokeAll() {
    await api.post("/api/auth/sessions", { all: true });
    await loadSessions();
  }

  async function start2fa() {
    const res = await api.post<{ secret: string; uri: string }>("/api/auth/2fa");
    setTwoFa((s) => ({ ...s, secret: res.secret, uri: res.uri }));
  }

  async function confirm2fa() {
    try {
      const res = await api.put<{ recoveryCodes: string[] }>("/api/auth/2fa", { totp });
      setTwoFa((s) => ({ ...s, enabled: true, recoveryCodes: res.recoveryCodes, secret: undefined }));
      setTotp("");
    } catch (err) {
      setError(err instanceof Error ? err.message : t(locale, "errorGeneric"));
    }
  }

  async function disable2fa() {
    try {
      await api.delete("/api/auth/2fa", { totp });
      setTwoFa({ enabled: false });
      setTotp("");
    } catch (err) {
      setError(err instanceof Error ? err.message : t(locale, "errorGeneric"));
    }
  }

  async function deleteAccount() {
    if (deleteConfirm !== "DELETE") {
      setError(t(locale, "deleteAccountConfirm"));
      return;
    }
    try {
      await api.delete("/api/settings", { password, confirm: "DELETE" });
      window.location.assign("/login");
    } catch (err) {
      setError(err instanceof Error ? err.message : t(locale, "errorGeneric"));
    }
  }

  return (
    <section className="space-y-8">
      <div>
        <h3 className="mb-3 text-sm font-semibold text-main">{t(locale, "activeSessions")}</h3>
        <div className="space-y-2">
          {sessions.map((s) => (
            <div key={s.id} className="flex items-center justify-between rounded-lg bg-secondary px-3 py-2 text-sm">
              <div>
                <p className="text-main">
                  {s.deviceName} {s.current && <span className="text-xs text-accent">· this device</span>}
                </p>
                <p className="text-xs text-secondary">{s.ip} · {new Date(s.lastActiveAt).toLocaleString()}</p>
              </div>
              {!s.current && (
                <button type="button" onClick={() => revoke(s.id)} className="text-xs text-danger hover:underline">
                  {t(locale, "revoke")}
                </button>
              )}
            </div>
          ))}
        </div>
        <button type="button" onClick={revokeAll} className="mt-2 text-sm text-danger hover:underline">
          {t(locale, "revokeAll")}
        </button>
      </div>

      <div>
        <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-main">
          <ShieldCheck className="h-4 w-4 text-accent" /> {t(locale, "twoFactor")}
        </h3>
        {twoFa.enabled ? (
          <div className="space-y-2">
            <p className="text-sm text-emerald-600 dark:text-emerald-400">Enabled</p>
            <input value={totp} onChange={(e) => setTotp(e.target.value)} placeholder="000000" className="w-32 rounded-lg bg-secondary px-3 py-2 text-sm" />
            <button type="button" onClick={disable2fa} className="block rounded-lg bg-secondary px-4 py-2 text-sm text-danger">
              {t(locale, "disable2fa")}
            </button>
          </div>
        ) : twoFa.secret ? (
          <div className="space-y-2">
            <p className="rounded-lg bg-secondary px-3 py-2 font-mono text-xs break-all text-main">{twoFa.secret}</p>
            <p className="text-xs text-secondary">Add this secret to your authenticator app, then confirm with a code.</p>
            <input value={totp} onChange={(e) => setTotp(e.target.value)} placeholder="000000" className="w-32 rounded-lg bg-secondary px-3 py-2 text-sm" />
            <button type="button" onClick={confirm2fa} className="block rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white">
              {t(locale, "enable2fa")}
            </button>
          </div>
        ) : (
          <button type="button" onClick={start2fa} className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white">
            {t(locale, "enable2fa")}
          </button>
        )}
        {twoFa.recoveryCodes && (
          <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 dark:border-amber-700 dark:bg-amber-950/40">
            <p className="mb-2 text-xs font-semibold text-amber-800 dark:text-amber-300">{t(locale, "recoveryCodes")}</p>
            <div className="grid grid-cols-2 gap-1 font-mono text-xs">
              {twoFa.recoveryCodes.map((c) => (
                <span key={c}>{c}</span>
              ))}
            </div>
          </div>
        )}
      </div>

      <div>
        <h3 className="mb-3 text-sm font-semibold text-danger">{t(locale, "deleteAccount")}</h3>
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder={t(locale, "password")}
          className="mb-2 w-full max-w-xs rounded-lg bg-secondary px-3 py-2 text-sm"
        />
        <input
          value={deleteConfirm}
          onChange={(e) => setDeleteConfirm(e.target.value)}
          placeholder={t(locale, "deleteAccountConfirm")}
          className="mb-2 w-full max-w-xs rounded-lg bg-secondary px-3 py-2 text-sm"
        />
        <button type="button" onClick={deleteAccount} className="flex items-center gap-2 rounded-lg bg-danger px-4 py-2 text-sm font-semibold text-white">
          <Trash2 className="h-4 w-4" /> {t(locale, "deleteAccount")}
        </button>
      </div>
      {error && <p className="text-sm text-danger">{error}</p>}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Appearance
// ---------------------------------------------------------------------------

function AppearanceTab() {
  const locale = useSessionStore((s) => s.locale);
  const theme = useSessionStore((s) => s.theme);
  const setTheme = useSessionStore((s) => s.setTheme);
  const setLocale = useSessionStore((s) => s.setLocale);

  async function persist(patch: Record<string, string>) {
    await api.patch("/api/settings", { preferences: patch }).catch(() => {});
  }

  return (
    <section className="space-y-6">
      <div>
        <h3 className="mb-2 text-sm font-semibold text-main">{t(locale, "theme")}</h3>
        <div className="flex gap-2">
          {([
            ["light", Sun], ["dark", Moon], ["system", Monitor],
          ] as Array<["light" | "dark" | "system", React.ComponentType<{ className?: string }>]>).map(
            ([key, Icon]) => (
              <button
                key={key}
                type="button"
                onClick={() => {
                  setTheme(key);
                  persist({ theme: key });
                }}
                className={cn("flex items-center gap-2 rounded-lg px-4 py-2 text-sm", theme === key ? "bg-accent text-white" : "bg-secondary text-main")}
              >
                <Icon className="h-4 w-4" /> {t(locale, key)}
              </button>
            )
          )}
        </div>
      </div>
      <div>
        <h3 className="mb-2 text-sm font-semibold text-main">{t(locale, "language")}</h3>
        <div className="flex gap-2">
          {LOCALES.map((l) => (
            <button
              key={l}
              type="button"
              onClick={() => {
                setLocale(l);
                persist({ locale: l });
              }}
              className={cn("rounded-lg px-4 py-2 text-sm", locale === l ? "bg-accent text-white" : "bg-secondary text-main")}
            >
              {l === "en" ? "English" : "فارسی"}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------

function NotificationsTab() {
  const locale = useSessionStore((s) => s.locale);
  const [pushGranted, setPushGranted] = useState(false);
  const [preview, setPreview] = useState(false);

  useEffect(() => {
    if ("Notification" in window) setPushGranted(Notification.permission === "granted");
  }, []);

  return (
    <section className="space-y-4">
      <ToggleRow
        label="Browser notifications"
        checked={pushGranted}
        onChange={async () => {
          if (!("Notification" in window)) return;
          const res = await Notification.requestPermission();
          setPushGranted(res === "granted");
        }}
      />
      <ToggleRow label="Message preview in notifications" checked={preview} onChange={setPreview} />
      <p className="rounded-lg bg-secondary px-3 py-2 text-xs text-secondary">
        Sensitive message content is hidden in notifications by default.
      </p>
    </section>
  );
}

// ---------------------------------------------------------------------------
// AI settings
// ---------------------------------------------------------------------------

function AiTab() {
  const locale = useSessionStore((s) => s.locale);
  const { data: modelsData } = useAiModelsSafe();
  const [allowTools, setAllowTools] = useState(true);
  const [providerConsent, setProviderConsent] = useState(false);
  const [dailyLimit, setDailyLimit] = useState(100000);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (modelsData?.settings) {
      setAllowTools(modelsData.settings.allowTools);
      setProviderConsent(modelsData.settings.providerConsent);
      setDailyLimit(modelsData.settings.dailyTokenLimit);
    }
  }, [modelsData]);

  async function save() {
    await api.patch("/api/ai/usage", { allowTools, providerConsent, dailyTokenLimit: dailyLimit });
    setSaved(true);
    setTimeout(() => setSaved(false), 1500);
  }

  async function clearHistory() {
    await api.delete("/api/ai/usage");
    window.location.reload();
  }

  return (
    <section className="space-y-5">
      <p className="rounded-lg bg-secondary px-3 py-2 text-xs text-secondary">{t(locale, "aiConsentNote")}</p>
      <ToggleRow label={t(locale, "aiConsent")} checked={providerConsent} onChange={setProviderConsent} />
      <ToggleRow label={t(locale, "aiToolsEnabled")} checked={allowTools} onChange={setAllowTools} />
      <label className="block">
        <span className="mb-1 block text-sm font-medium text-secondary">{t(locale, "dailyLimit")}</span>
        <input
          type="number"
          value={dailyLimit}
          min={1000}
          max={10000000}
          onChange={(e) => setDailyLimit(Number(e.target.value))}
          className="w-48 rounded-lg bg-secondary px-3 py-2 text-sm text-main"
        />
      </label>
      {modelsData?.usage && (
        <p className="text-xs text-secondary">
          {t(locale, "usageToday")}: {modelsData.usage.tokensToday.toLocaleString()}
        </p>
      )}
      <div className="flex gap-2">
        <button type="button" onClick={save} className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white">
          {saved ? t(locale, "saved") : t(locale, "save")}
        </button>
        <button type="button" onClick={clearHistory} className="rounded-lg bg-secondary px-4 py-2 text-sm text-danger">
          Clear AI history
        </button>
      </div>
    </section>
  );
}

function useAiModelsSafe() {
  return useAiModels();
}

// ---------------------------------------------------------------------------
// Shared row controls
// ---------------------------------------------------------------------------

function LabeledInput({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium text-secondary">{label}</span>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-lg border border-app bg-secondary px-3 py-2 text-sm text-main outline-none focus:border-accent"
      />
    </label>
  );
}

function SelectRow({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: string[];
  onChange: (v: string) => void;
}) {
  return (
    <label className="flex items-center justify-between gap-4">
      <span className="text-sm text-main">{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="rounded-lg bg-secondary px-3 py-1.5 text-sm text-main outline-none"
      >
        {options.map((o) => (
          <option key={o} value={o}>{o}</option>
        ))}
      </select>
    </label>
  );
}

function ToggleRow({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-center justify-between gap-4">
      <span className="text-sm text-main">{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={cn("h-6 w-11 rounded-full transition-colors", checked ? "bg-accent" : "bg-tertiary")}
      >
        <span className={cn("block h-5 w-5 translate-x-0.5 rounded-full bg-white transition-transform rtl:translate-x-[-2px]", checked ? "translate-x-[22px] rtl:translate-x-[-22px]" : "")} />
      </button>
    </label>
  );
}

void useQueryClient;
void Loader2;
