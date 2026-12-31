"use client";

import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Monitor, Moon, Sun, ShieldCheck, Download, Trash2, Upload, MailCheck, Loader2, RotateCcw,
  Bell, BellRing, Send, Smartphone, Laptop, RefreshCw,
} from "lucide-react";
import { api } from "@/lib/api";
import { useSessionStore, type CurrentUser } from "@/stores/session-store";
import { t, LOCALES } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useAiModels, uploadFile } from "@/hooks/use-app-data";
import { useAppearanceContext } from "@/shared/appearance/appearance-context";
import {
  APPEARANCE_ACCENTS,
  APPEARANCE_DENSITIES,
  APPEARANCE_FONT_SIZES,
  type AppearanceAccent,
  type AppearanceDensity,
  type AppearanceFontSize,
} from "@/shared/appearance/appearance";
import {
  APPEARANCE_ACCENT_LABELS,
  APPEARANCE_DENSITY_LABELS,
  APPEARANCE_FONT_SIZE_LABELS,
  appearanceCopy,
  appearanceLabel,
} from "@/shared/appearance/appearance-labels";
import { AnimationControlCenter } from "./animation-control-center";
import { usePushContext } from "@/features/push-notifications/push-provider";
import { usePushPromptStore } from "@/features/push-notifications/push-prompt-store";
import {
  deviceId, listPushSubscriptions, removePushSubscriptionById, sendTestPush, unregisterCurrentDevice,
  type PushSubscriptionMetadata,
} from "@/features/push-notifications/push-client";
import { Button, toast } from "@/components/ui/primitives";

type Tab = "profile" | "privacy" | "security" | "appearance" | "notifications" | "ai";

interface SessionRow {
  id: string;
  deviceName: string;
  ip: string;
  createdAt: string;
  lastActiveAt: string;
  current: boolean;
}

interface SettingsResponse {
  privacy: Record<string, unknown>;
  notifications: Record<string, unknown>;
  preferences: Record<string, unknown>;
}

function useUpdateUser() {
  const setUser = useSessionStore((s) => s.setUser);
  return (patch: Partial<CurrentUser>) => {
    const current = useSessionStore.getState().user;
    if (current) setUser({ ...current, ...patch });
  };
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
        <div className="mb-6 flex flex-wrap gap-2" role="tablist">
          {tabs.map((x) => (
            <button
              key={x.key}
              type="button"
              role="tab"
              aria-selected={tab === x.key}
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
  const updateUser = useUpdateUser();
  const [displayName, setDisplayName] = useState(user?.displayName ?? "");
  const [username, setUsername] = useState(user?.username ?? "");
  const [bio, setBio] = useState(user?.bio ?? "");
  const [statusText, setStatusText] = useState(user?.statusText ?? "");
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [avatarPending, setAvatarPending] = useState(false);
  const [avatarUrl, setAvatarUrl] = useState<string | null>(
    user?.avatarFileId ? `/api/files/${user.avatarFileId}?inline=1` : null
  );
  const [verifyMsg, setVerifyMsg] = useState<string | null>(null);

  async function save() {
    setPending(true);
    setError(null);
    try {
      const res = await api.patch<{ user: Partial<CurrentUser> }>("/api/auth/me", {
        displayName,
        username,
        bio,
        statusText,
      });
      updateUser(res.user);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (err) {
      setError(err instanceof Error ? err.message : t(locale, "errorGeneric"));
    } finally {
      setPending(false);
    }
  }

  async function uploadAvatar(file: File) {
    setAvatarPending(true);
    setError(null);
    try {
      const asset = await uploadFile(file);
      const res = await api.patch<{ user: Partial<CurrentUser> }>("/api/auth/me", { avatarFileId: asset.id });
      updateUser(res.user);
      setAvatarUrl(`/api/files/${asset.id}?inline=1`);
    } catch (err) {
      setError(err instanceof Error ? err.message : t(locale, "uploadFailed"));
    } finally {
      setAvatarPending(false);
    }
  }

  async function resendVerification() {
    if (!user?.email) return;
    setError(null);
    try {
      await api.post("/api/auth/resend-verification", { email: user.email });
      setVerifyMsg(t(locale, "verificationSent"));
    } catch (err) {
      setError(err instanceof Error ? err.message : t(locale, "errorGeneric"));
    }
  }

  return (
    <section className="space-y-4">
      <div className="flex items-center gap-4">
        <div className="flex h-16 w-16 items-center justify-center overflow-hidden rounded-full bg-gradient-to-br from-sky-500 to-indigo-500 text-lg font-semibold text-white">
          {avatarUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={avatarUrl} alt={user?.displayName ?? "Avatar"} className="h-full w-full object-cover" />
          ) : (
            (user?.displayName ?? "?").slice(0, 2).toUpperCase()
          )}
        </div>
        <label className="flex cursor-pointer items-center gap-2 rounded-lg bg-secondary px-4 py-2 text-sm text-main hover:bg-tertiary">
          {avatarPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
          {t(locale, "uploadAvatar")}
          <input
            type="file"
            accept="image/*"
            className="hidden"
            aria-label={t(locale, "uploadAvatar")}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void uploadAvatar(f);
              e.target.value = "";
            }}
          />
        </label>
      </div>

      {!user?.emailVerified && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
          <span className="flex items-center gap-1.5">
            <MailCheck className="h-4 w-4" /> {t(locale, "emailNotVerified")}
          </span>
          <button
            type="button"
            onClick={() => void resendVerification()}
            className="rounded-lg bg-secondary px-3 py-1 text-xs text-main hover:bg-tertiary"
          >
            {t(locale, "resendVerification")}
          </button>
        </div>
      )}
      {verifyMsg && <p role="status" className="text-xs text-emerald-600 dark:text-emerald-400">{verifyMsg}</p>}

      <LabeledInput label={t(locale, "displayName")} value={displayName} onChange={setDisplayName} />
      <LabeledInput label={t(locale, "username")} value={username} onChange={setUsername} />
      <LabeledInput label={t(locale, "bio")} value={bio} onChange={setBio} />
      <LabeledInput label={t(locale, "status")} value={statusText} onChange={setStatusText} />
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      <button
        type="button"
        onClick={() => void save()}
        disabled={pending}
        className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
      >
        {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : saved ? t(locale, "savedOk") : t(locale, "save")}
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
  const updateUser = useUpdateUser();
  const [privacy, setPrivacy] = useState<Record<string, string | boolean>>({
    lastSeen: "everyone",
    onlineStatus: "everyone",
    profilePhoto: "everyone",
    readReceipts: true,
  });
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (user?.privacy) setPrivacy((p) => ({ ...p, ...user.privacy }));
  }, [user]);

  async function save(patch: Record<string, string | boolean>) {
    setPending(true);
    setError(null);
    try {
      const res = await api.patch<SettingsResponse>("/api/settings", { privacy: patch });
      const next = res.privacy as Record<string, string | boolean>;
      setPrivacy((p) => ({ ...p, ...next }));
      updateUser({ privacy: next });
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
    } catch (err) {
      setError(err instanceof Error ? err.message : t(locale, "errorGeneric"));
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="space-y-5">
      <SelectRow
        label={t(locale, "lastSeenVisibility")}
        value={String(privacy.lastSeen)}
        options={["everyone", "contacts", "nobody"]}
        disabled={pending}
        onChange={(v) => void save({ lastSeen: v })}
      />
      <SelectRow
        label={t(locale, "onlineStatusVisibility")}
        value={String(privacy.onlineStatus ?? "everyone")}
        options={["everyone", "contacts", "nobody"]}
        disabled={pending}
        onChange={(v) => void save({ onlineStatus: v })}
      />
      <SelectRow
        label={t(locale, "profilePhotoVisibility")}
        value={String(privacy.profilePhoto)}
        options={["everyone", "contacts", "nobody"]}
        disabled={pending}
        onChange={(v) => void save({ profilePhoto: v })}
      />
      <ToggleRow
        label={t(locale, "readReceipts")}
        checked={privacy.readReceipts !== false}
        onChange={(v) => void save({ readReceipts: v })}
      />
      <p className="rounded-lg bg-secondary px-3 py-2 text-xs text-secondary">
        {t(locale, "e2eeUnavailable")}
      </p>
      <button
        type="button"
        onClick={async () => {
          const res = await api.post("/api/settings", { format: "json" });
          const blob = new Blob([JSON.stringify(res, null, 2)], { type: "application/json" });
          const a = document.createElement("a");
          a.href = URL.createObjectURL(blob);
          a.download = "nova-data-export.json";
          a.click();
          URL.revokeObjectURL(a.href);
        }}
        className="flex items-center gap-2 rounded-lg bg-secondary px-4 py-2 text-sm text-main hover:bg-tertiary"
      >
        <Download className="h-4 w-4" /> {t(locale, "exportData")}
      </button>
      {saved && <p role="status" className="text-xs text-emerald-600 dark:text-emerald-400">{t(locale, "saved")}</p>}
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Security (sessions + 2FA + account deletion)
// ---------------------------------------------------------------------------

function SecurityTab() {
  const locale = useSessionStore((s) => s.locale);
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
    setError(null);
    try {
      const res = await api.post<{ secret: string; uri: string }>("/api/auth/2fa");
      setTwoFa((s) => ({ ...s, secret: res.secret, uri: res.uri }));
    } catch (err) {
      setError(err instanceof Error ? err.message : t(locale, "errorGeneric"));
    }
  }

  async function confirm2fa() {
    setError(null);
    try {
      const res = await api.put<{ recoveryCodes: string[] }>("/api/auth/2fa", { totp });
      setTwoFa((s) => ({ ...s, enabled: true, recoveryCodes: res.recoveryCodes, secret: undefined }));
      setTotp("");
    } catch (err) {
      setError(err instanceof Error ? err.message : t(locale, "errorGeneric"));
    }
  }

  async function disable2fa() {
    setError(null);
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
    setError(null);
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
                  {s.deviceName} {s.current && <span className="text-xs text-accent">• this device</span>}
                </p>
                <p className="text-xs text-secondary">{s.ip} • {new Date(s.lastActiveAt).toLocaleString()}</p>
              </div>
              {!s.current && (
                <button type="button" onClick={() => void revoke(s.id)} className="text-xs text-danger hover:underline">
                  {t(locale, "revoke")}
                </button>
              )}
            </div>
          ))}
        </div>
        <button type="button" onClick={() => void revokeAll()} className="mt-2 text-sm text-danger hover:underline">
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
            <input value={totp} onChange={(e) => setTotp(e.target.value)} placeholder="000000" aria-label="TOTP code" className="w-32 rounded-lg bg-secondary px-3 py-2 text-sm" />
            <button type="button" onClick={() => void disable2fa()} className="block rounded-lg bg-secondary px-4 py-2 text-sm text-danger">
              {t(locale, "disable2fa")}
            </button>
          </div>
        ) : twoFa.secret ? (
          <div className="space-y-2">
            <p className="rounded-lg bg-secondary px-3 py-2 font-mono text-xs break-all text-main" data-testid="totp-secret">{twoFa.secret}</p>
            <p className="text-xs text-secondary">Add this secret to your authenticator app, then confirm with a code.</p>
            <input value={totp} onChange={(e) => setTotp(e.target.value)} placeholder="000000" aria-label="TOTP code" className="w-32 rounded-lg bg-secondary px-3 py-2 text-sm" />
            <button type="button" onClick={() => void confirm2fa()} className="block rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white">
              {t(locale, "enable2fa")}
            </button>
          </div>
        ) : (
          <button type="button" onClick={() => void start2fa()} className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white">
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
          aria-label={t(locale, "password")}
          className="mb-2 w-full max-w-xs rounded-lg bg-secondary px-3 py-2 text-sm"
        />
        <input
          value={deleteConfirm}
          onChange={(e) => setDeleteConfirm(e.target.value)}
          placeholder={t(locale, "deleteAccountConfirm")}
          aria-label={t(locale, "deleteAccountConfirm")}
          className="mb-2 w-full max-w-xs rounded-lg bg-secondary px-3 py-2 text-sm"
        />
        <button type="button" onClick={() => void deleteAccount()} className="flex items-center gap-2 rounded-lg bg-danger px-4 py-2 text-sm font-semibold text-white">
          <Trash2 className="h-4 w-4" /> {t(locale, "deleteAccount")}
        </button>
      </div>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Appearance
// ---------------------------------------------------------------------------

const ACCENT_SWATCHES: Record<AppearanceAccent, string> = {
  indigo: "#4f46e5",
  violet: "#7c3aed",
  emerald: "#059669",
  rose: "#e11d48",
  amber: "#d97706",
  sky: "#0284c7",
};

function AppearanceTab() {
  const locale = useSessionStore((s) => s.locale);
  const theme = useSessionStore((s) => s.theme);
  const setTheme = useSessionStore((s) => s.setTheme);
  const setLocale = useSessionStore((s) => s.setLocale);
  const updateUser = useUpdateUser();
  const {
    preferences: appearance,
    syncState: appearanceSyncState,
    setAppearance,
    reset: resetAppearance,
  } = useAppearanceContext();
  const isDefaultAppearance =
    appearance.accent === "indigo" && appearance.density === "comfortable" && appearance.fontSize === "medium";

  async function persist(patch: Record<string, string>) {
    try {
      const res = await api.patch<SettingsResponse>("/api/settings", { preferences: patch });
      updateUser({ preferences: res.preferences as CurrentUser["preferences"] });
    } catch {
      /* local preference remains applied; server sync can be retried */
    }
  }

  return (
    <section className="space-y-6">
      <div>
        <h3 className="mb-2 text-sm font-semibold text-main">{t(locale, "theme")}</h3>
        <div className="flex flex-wrap gap-2">
          {([
            ["light", Sun], ["dark", Moon], ["system", Monitor],
          ] as Array<["light" | "dark" | "system", React.ComponentType<{ className?: string }>]>).map(
            ([key, Icon]) => (
              <button
                key={key}
                type="button"
                aria-pressed={theme === key}
                onClick={() => {
                  setTheme(key);
                  void persist({ theme: key });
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
              aria-pressed={locale === l}
              onClick={() => {
                setLocale(l);
                void persist({ locale: l });
              }}
              className={cn("rounded-lg px-4 py-2 text-sm", locale === l ? "bg-accent text-white" : "bg-secondary text-main")}
            >
              {l === "en" ? "English" : "فارسی"}
            </button>
          ))}
        </div>
      </div>

      {/* Visual personalization: accent, density and font size */}
      <div className="space-y-5 rounded-2xl border border-app bg-secondary/40 p-4" data-testid="appearance-personalization">
        <div>
          <h3 className="text-sm font-semibold text-main">{appearanceCopy("accent", locale)}</h3>
          <p className="mt-0.5 text-xs text-secondary">{appearanceCopy("accentHint", locale)}</p>
          <div className="mt-2.5 flex flex-wrap gap-2" role="group" aria-label={appearanceCopy("accent", locale)}>
            {APPEARANCE_ACCENTS.map((accent) => {
              const active = appearance.accent === accent;
              const label = appearanceLabel(APPEARANCE_ACCENT_LABELS[accent], locale);
              return (
                <button
                  key={accent}
                  type="button"
                  aria-pressed={active}
                  aria-label={label}
                  data-testid={`accent-${accent}`}
                  onClick={() => setAppearance({ accent })}
                  className={cn(
                    "flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors",
                    active ? "border-accent bg-app text-main ring-2 ring-accent/30" : "border-app bg-app text-secondary hover:bg-tertiary"
                  )}
                >
                  <span
                    className="h-4 w-4 rounded-full ring-2 ring-white/70 dark:ring-black/30"
                    style={{ backgroundColor: ACCENT_SWATCHES[accent] }}
                    aria-hidden="true"
                  />
                  {label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <h3 className="text-sm font-semibold text-main">{appearanceCopy("density", locale)}</h3>
            <p className="mt-0.5 text-xs text-secondary">{appearanceCopy("densityHint", locale)}</p>
            <div className="mt-2 flex gap-2" role="group" aria-label={appearanceCopy("density", locale)}>
              {APPEARANCE_DENSITIES.map((density: AppearanceDensity) => (
                <button
                  key={density}
                  type="button"
                  aria-pressed={appearance.density === density}
                  onClick={() => setAppearance({ density })}
                  className={cn(
                    "rounded-lg px-3 py-1.5 text-xs font-medium",
                    appearance.density === density ? "bg-accent text-white" : "bg-secondary text-main hover:bg-tertiary"
                  )}
                >
                  {appearanceLabel(APPEARANCE_DENSITY_LABELS[density], locale)}
                </button>
              ))}
            </div>
          </div>
          <div>
            <h3 className="text-sm font-semibold text-main">{appearanceCopy("fontSize", locale)}</h3>
            <p className="mt-0.5 text-xs text-secondary">{appearanceCopy("fontSizeHint", locale)}</p>
            <div className="mt-2 flex gap-2" role="group" aria-label={appearanceCopy("fontSize", locale)}>
              {APPEARANCE_FONT_SIZES.map((size: AppearanceFontSize) => (
                <button
                  key={size}
                  type="button"
                  aria-pressed={appearance.fontSize === size}
                  onClick={() => setAppearance({ fontSize: size })}
                  className={cn(
                    "rounded-lg px-3 py-1.5 text-xs font-medium",
                    appearance.fontSize === size ? "bg-accent text-white" : "bg-secondary text-main hover:bg-tertiary"
                  )}
                >
                  {appearanceLabel(APPEARANCE_FONT_SIZE_LABELS[size], locale)}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={resetAppearance}
            disabled={isDefaultAppearance}
            className="inline-flex items-center gap-1.5 rounded-lg bg-secondary px-3 py-1.5 text-xs font-medium text-main hover:bg-tertiary disabled:opacity-40"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            {appearanceCopy("resetAppearance", locale)}
          </button>
          <span role="status" className="text-xs text-secondary" data-testid="appearance-sync-state">
            {appearanceSyncState === "syncing" && appearanceCopy("appearanceSyncing", locale)}
            {appearanceSyncState === "synced" && appearanceCopy("appearanceSaved", locale)}
            {appearanceSyncState === "error" && (
              <span className="text-danger">{appearanceCopy("appearanceSyncFailed", locale)}</span>
            )}
          </span>
        </div>
      </div>

      <AnimationControlCenter />
    </section>
  );
}

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------

type NotifValue = boolean | string;
type NotifPrefs = Record<string, NotifValue>;

function NotificationsTab() {
  const locale = useSessionStore((s) => s.locale);
  const user = useSessionStore((s) => s.user);
  const updateUser = useUpdateUser();
  const { configured, supported, permission, refreshPermission } = usePushContext();
  const promptVisible = usePushPromptStore((s) => s.visible);
  const openPrompt = usePushPromptStore((s) => s.open);

  const [notif, setNotif] = useState<NotifPrefs>({
    inAppMessages: true,
    inAppSecurity: true,
    pushEnabled: false,
    previewMessages: false,
    pushMessages: true,
    pushGroups: true,
    pushChannels: true,
    pushMentions: true,
    pushCalls: true,
    pushSound: true,
    pushPreview: false,
    pushPrivatePreview: false,
    dndEnabled: false,
    dndStart: "22:00",
    dndEnd: "07:00",
  });
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [deviceBusy, setDeviceBusy] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const localDeviceId = typeof window !== "undefined" ? deviceId() : "unknown-device";

  useEffect(() => {
    if (user?.notifications) {
      setNotif((n) => ({ ...n, ...(user.notifications as NotifPrefs) }));
    }
  }, [user]);

  // Re-read browser permission whenever the pre-permission dialog closes or the tab regains focus.
  useEffect(() => {
    if (!promptVisible) refreshPermission();
  }, [promptVisible, refreshPermission]);

  const subscriptionsQuery = useQuery({
    queryKey: ["push-subscriptions"],
    queryFn: listPushSubscriptions,
    enabled: permission === "granted",
    refetchOnWindowFocus: true,
  });

  async function save(patch: Record<string, NotifValue>) {
    setPending(true);
    setError(null);
    try {
      const res = await api.patch<SettingsResponse>("/api/settings", { notifications: patch });
      const next = res.notifications as NotifPrefs;
      setNotif((n) => ({ ...n, ...next }));
      updateUser({ notifications: next });
    } catch (err) {
      setError(err instanceof Error ? err.message : t(locale, "errorGeneric"));
    } finally {
      setPending(false);
    }
  }

  async function togglePush() {
    if (notif.pushEnabled === true && permission === "granted") {
      // Turn off on this device: update the account pref and drop the local endpoint.
      setPending(true);
      setError(null);
      try {
        await unregisterCurrentDevice().catch(() => {});
        await save({ pushEnabled: false });
        await subscriptionsQuery.refetch();
      } finally {
        setPending(false);
      }
      return;
    }
    // Enabling always goes through the explanation dialog: requestPermission is
    // only called from an explicit click on its "Enable notifications" button.
    openPrompt("settings");
  }

  async function testPush() {
    setTesting(true);
    setError(null);
    try {
      const res = await sendTestPush();
      if (!res.configured) {
        toast({ title: "Push is not configured", description: "VAPID keys are missing on the server.", tone: "info" });
      } else if (res.attempted === 0) {
        toast({ title: "No devices registered", description: "Enable notifications on this device first.", tone: "info" });
      } else if (res.delivered > 0) {
        toast({ title: "Test notification sent", description: `${res.delivered} of ${res.attempted} device(s) accepted the push.`, tone: "success" });
      } else {
        toast({ title: "Test notification failed", description: `${res.failed} device(s) rejected the push.`, tone: "error" });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t(locale, "errorGeneric"));
    } finally {
      setTesting(false);
    }
  }

  async function removeDevice(sub: PushSubscriptionMetadata) {
    setDeviceBusy(sub.id);
    setError(null);
    try {
      if (sub.deviceId === localDeviceId) {
        await unregisterCurrentDevice().catch(() => {});
      }
      await removePushSubscriptionById(sub.id);
      await subscriptionsQuery.refetch();
      toast({ title: "Device removed", tone: "success" });
    } catch (err) {
      setError(err instanceof Error ? err.message : t(locale, "errorGeneric"));
    } finally {
      setDeviceBusy(null);
    }
  }

  const permissionNote =
    permission === "unsupported"
      ? "Browser notifications are not supported in this browser."
      : permission === "denied"
        ? "Browser notifications are blocked in your browser settings."
        : permission === "granted"
          ? configured
            ? "This device is allowed to receive push notifications. Content stays hidden unless you enable previews below."
            : "Notifications are allowed in this browser, but Web Push isn't configured on this server."
          : configured
            ? "Sensitive message content is hidden in notifications by default. Enable notifications to register this device."
            : "Web Push isn't configured on this server yet. In-app notifications still work while Nova is open.";

  const devices = subscriptionsQuery.data ?? [];
  const pushOn = notif.pushEnabled === true && permission === "granted";

  return (
    <section className="space-y-6">
      {/* Device / browser push */}
      <div className="space-y-3 rounded-2xl border border-app bg-secondary/40 p-4">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent/10 text-accent">
            {pushOn ? <BellRing className="h-5 w-5" aria-hidden="true" /> : <Bell className="h-5 w-5" aria-hidden="true" />}
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-semibold text-main">Push notifications on this device</h3>
            <p className="mt-0.5 text-xs text-secondary">{permissionNote}</p>
          </div>
        </div>

        <ToggleRow
          label={t(locale, "browserNotifications")}
          checked={pushOn}
          onChange={() => void togglePush()}
        />

        {permission === "denied" && (
          <div role="note" className="rounded-xl border border-app bg-app p-3 text-xs text-secondary">
            <p className="font-medium text-main">Notifications are blocked</p>
            <p className="mt-1">
              To re-enable, open your browser&apos;s site settings for this address and allow notifications, then reload Nova.
              On iPhone/iPad, add Nova to the Home Screen first and allow notifications in iOS Settings. We won&apos;t ask again
              automatically.
            </p>
          </div>
        )}

        {permission === "unsupported" && (
          <p className="rounded-xl border border-app bg-app p-3 text-xs text-secondary">
            For notifications on iPhone/iPad, install Nova to the Home Screen (Share &rarr; Add to Home Screen) and open it from
            there. Desktop Chrome, Edge and Firefox are supported over HTTPS.
          </p>
        )}

        <div className="flex flex-wrap gap-2">
          {permission === "default" && (
            <Button
              size="sm"
              variant="primary"
              icon={<Bell className="h-3.5 w-3.5" aria-hidden="true" />}
              onClick={() => openPrompt("settings")}
              disabled={!supported}
            >
              Enable notifications
            </Button>
          )}
          {permission === "granted" && (
            <Button
              size="sm"
              variant="secondary"
              loading={testing}
              disabled={testing}
              icon={<Send className="h-3.5 w-3.5" aria-hidden="true" />}
              onClick={() => void testPush()}
            >
              Send test notification
            </Button>
          )}
          {permission === "granted" && (
            <Button
              size="sm"
              variant="ghost"
              icon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
              onClick={() => void subscriptionsQuery.refetch()}
              disabled={subscriptionsQuery.isFetching}
            >
              Refresh devices
            </Button>
          )}
        </div>

        {permission === "granted" && (
          <div>
            <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-secondary">
              Registered devices ({devices.length})
            </p>
            {devices.length === 0 ? (
              <p className="rounded-xl border border-dashed border-app px-3 py-2 text-xs text-secondary">
                No devices are registered yet. Turn on Browser notifications above to register this browser.
              </p>
            ) : (
              <ul className="space-y-1.5">
                {devices.map((sub) => (
                  <li key={sub.id} className="flex items-center gap-2 rounded-xl border border-app bg-app px-3 py-2">
                    {sub.platform === "android" || sub.platform === "ios" ? (
                      <Smartphone className="h-4 w-4 shrink-0 text-secondary" aria-hidden="true" />
                    ) : (
                      <Laptop className="h-4 w-4 shrink-0 text-secondary" aria-hidden="true" />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-medium text-main">
                        {sub.browser === "unknown" ? "Browser" : sub.browser.charAt(0).toUpperCase() + sub.browser.slice(1)}
                        {" · "}
                        {sub.platform === "unknown" ? "Unknown device" : sub.platform}
                        {sub.deviceId === localDeviceId && <span className="text-accent"> · this device</span>}
                      </p>
                      <p className="truncate text-[10px] text-secondary">
                        Added {new Date(sub.createdAt).toLocaleDateString()}
                        {sub.lastDeliveryAt ? ` · Last delivery ${new Date(sub.lastDeliveryAt).toLocaleString()}` : ""}
                        {sub.failureCount > 0 ? ` · ${sub.failureCount} failed attempt(s)` : ""}
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      loading={deviceBusy === sub.id}
                      disabled={deviceBusy !== null}
                      onClick={() => void removeDevice(sub)}
                      className="text-danger"
                    >
                      Remove
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      {/* Categories & behaviour */}
      <div className="space-y-3">
        <h3 className="text-sm font-semibold text-main">Push categories</h3>
        <ToggleRow label="Direct messages" checked={notif.pushMessages !== false} onChange={(v) => void save({ pushMessages: v })} />
        <ToggleRow label="Group messages" checked={notif.pushGroups !== false} onChange={(v) => void save({ pushGroups: v })} />
        <ToggleRow label="Channel messages" checked={notif.pushChannels !== false} onChange={(v) => void save({ pushChannels: v })} />
        <ToggleRow label="Mentions" checked={notif.pushMentions !== false} onChange={(v) => void save({ pushMentions: v })} />
        <ToggleRow label="Calls" checked={notif.pushCalls !== false} onChange={(v) => void save({ pushCalls: v })} />
        <ToggleRow label="Notification sound" checked={notif.pushSound !== false} onChange={(v) => void save({ pushSound: v })} />
      </div>

      {/* Privacy / previews */}
      <div className="space-y-3">
        <h3 className="text-sm font-semibold text-main">Content &amp; privacy</h3>
        <ToggleRow
          label={t(locale, "messagePreview")}
          checked={notif.previewMessages === true}
          onChange={(v) => void save({ previewMessages: v })}
        />
        <ToggleRow
          label="Show message previews in push notifications"
          checked={notif.pushPreview !== false}
          onChange={(v) => void save({ pushPreview: v })}
        />
        <ToggleRow
          label="Show private chat previews"
          checked={notif.pushPrivatePreview === true}
          onChange={(v) => void save({ pushPrivatePreview: v })}
        />
        <p className="rounded-lg bg-secondary px-3 py-2 text-xs text-secondary">
          Sender names are shown, but message text and private-chat content are hidden in push notifications unless you turn
          these preview options on. Muted conversations never send push notifications.
        </p>
      </div>

      {/* Quiet hours */}
      <div className="space-y-3">
        <h3 className="text-sm font-semibold text-main">Quiet hours</h3>
        <ToggleRow
          label="Do not disturb"
          checked={notif.dndEnabled === true}
          onChange={(v) => void save({ dndEnabled: v })}
        />
        {notif.dndEnabled === true && (
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-secondary">Quiet hours start</span>
              <input
                type="time"
                value={typeof notif.dndStart === "string" ? notif.dndStart : "22:00"}
                onChange={(e) => setNotif((n) => ({ ...n, dndStart: e.target.value }))}
                onBlur={(e) => void save({ dndStart: e.target.value || "22:00" })}
                className="nova-input"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-secondary">Quiet hours end</span>
              <input
                type="time"
                value={typeof notif.dndEnd === "string" ? notif.dndEnd : "07:00"}
                onChange={(e) => setNotif((n) => ({ ...n, dndEnd: e.target.value }))}
                onBlur={(e) => void save({ dndEnd: e.target.value || "07:00" })}
                className="nova-input"
              />
            </label>
          </div>
        )}
        {notif.dndEnabled === true && (
          <p className="text-xs text-secondary">Silent pushes are skipped during your quiet hours (evaluated in UTC on the server).</p>
        )}
      </div>

      {/* In-app */}
      <div className="space-y-3">
        <h3 className="text-sm font-semibold text-main">In-app</h3>
        <ToggleRow
          label="In-app messages"
          checked={notif.inAppMessages !== false}
          onChange={(v) => void save({ inAppMessages: v })}
        />
        <ToggleRow
          label="In-app security alerts"
          checked={notif.inAppSecurity !== false}
          onChange={(v) => void save({ inAppSecurity: v })}
        />
      </div>

      {pending && <Loader2 className="h-4 w-4 animate-spin text-secondary" aria-hidden="true" />}
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    </section>
  );
}

// ---------------------------------------------------------------------------
// AI settings
// ---------------------------------------------------------------------------

function AiTab() {
  const locale = useSessionStore((s) => s.locale);
  const queryClient = useQueryClient();
  const { data: modelsData } = useAiModels();
  const [allowTools, setAllowTools] = useState(true);
  const [providerConsent, setProviderConsent] = useState(false);
  const [dailyLimit, setDailyLimit] = useState(100000);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (modelsData?.settings) {
      setAllowTools(modelsData.settings.allowTools);
      setProviderConsent(modelsData.settings.providerConsent);
      setDailyLimit(modelsData.settings.dailyTokenLimit);
    }
  }, [modelsData]);

  async function save() {
    setError(null);
    try {
      await api.patch("/api/ai/usage", { allowTools, providerConsent, dailyTokenLimit: dailyLimit });
      queryClient.invalidateQueries({ queryKey: ["ai-models"] });
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
    } catch (err) {
      setError(err instanceof Error ? err.message : t(locale, "errorGeneric"));
    }
  }

  async function clearHistory() {
    await api.delete("/api/ai/usage");
    queryClient.invalidateQueries({ queryKey: ["ai-conversations"] });
    queryClient.invalidateQueries({ queryKey: ["ai-models"] });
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
        <button type="button" onClick={() => void save()} className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white">
          {saved ? t(locale, "saved") : t(locale, "save")}
        </button>
        <button type="button" onClick={() => void clearHistory()} className="rounded-lg bg-secondary px-4 py-2 text-sm text-danger">
          Clear AI history
        </button>
      </div>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    </section>
  );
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
  disabled,
}: {
  label: string;
  value: string;
  options: string[];
  onChange: (v: string) => void;
  disabled?: boolean;
}) {
  return (
    <label className="flex items-center justify-between gap-4">
      <span className="text-sm text-main">{label}</span>
      <select
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className="rounded-lg bg-secondary px-3 py-1.5 text-sm text-main outline-none disabled:opacity-50"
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
        aria-label={label}
        onClick={() => onChange(!checked)}
        className={cn("h-6 w-11 shrink-0 rounded-full transition-colors", checked ? "bg-accent" : "bg-tertiary")}
      >
        <span className={cn("block h-5 w-5 rounded-full bg-white transition-transform", checked ? "translate-x-[22px] rtl:-translate-x-[22px]" : "translate-x-0.5 rtl:-translate-x-0.5")} />
      </button>
    </label>
  );
}
