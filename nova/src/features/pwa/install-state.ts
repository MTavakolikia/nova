/**
 * Device-local PWA install state machine (never synced to account prefs).
 *
 * States: unknown | installable | not-installable | installed | dismissed | cooldown
 * - Dismissing ("Maybe later" / close) starts a 5-day cooldown.
 * - Installing, running standalone, or the `appinstalled` event permanently
 *   stops the install prompt (persisted locally).
 */
export type InstallState =
  | "unknown"
  | "installable"
  | "not-installable"
  | "installed"
  | "dismissed"
  | "cooldown";

export const INSTALL_STORAGE_KEY = "nova.pwa.install.v1";
export const INSTALL_COOLDOWN_MS = 5 * 24 * 60 * 60 * 1000; // 5 days
export const INSTALL_PROMPT_DELAY_MS = 12_000; // never on immediate first load

export interface InstallStorage {
  installedAt?: number;
  dismissedAt?: number;
  installed?: boolean;
}

export interface InstallEnvironment {
  supported: boolean;
  hasDeferredPrompt: boolean;
  standalone: boolean;
  isIosSafari: boolean;
  stored: InstallStorage;
  now: number;
}

export function readInstallStorage(storage: Pick<Storage, "getItem"> | null | undefined): InstallStorage {
  if (!storage) return {};
  try {
    const raw = storage.getItem(INSTALL_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const value = parsed as Record<string, unknown>;
    return {
      installed: value.installed === true ? true : undefined,
      installedAt: typeof value.installedAt === "number" ? value.installedAt : undefined,
      dismissedAt: typeof value.dismissedAt === "number" ? value.dismissedAt : undefined,
    };
  } catch {
    return {};
  }
}

export function writeInstallStorage(
  storage: Pick<Storage, "setItem"> | null | undefined,
  next: InstallStorage
): void {
  if (!storage) return;
  try {
    storage.setItem(INSTALL_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Private mode / storage quota: silently ignore, state remains in-memory.
  }
}

export function isStandaloneMode(
  matchMediaStandalone: boolean,
  navigatorStandalone?: boolean
): boolean {
  return Boolean(matchMediaStandalone || navigatorStandalone);
}

export function isIosSafari(userAgent: string, maxTouchPoints = 0, platform = ""): boolean {
  const isIosDevice = /iphone|ipad|ipod/i.test(userAgent) || (platform === "MacIntel" && maxTouchPoints > 1);
  const isWebKit = /safari/i.test(userAgent) && !/chrome|crios|fxios|edgios|android/i.test(userAgent);
  return isIosDevice && isWebKit;
}

/** Pure state resolution used by the provider and unit tests. */
export function computeInstallState(env: InstallEnvironment): InstallState {
  if (env.stored.installed || env.standalone) return "installed";
  if (env.stored.dismissedAt) {
    const elapsed = env.now - env.stored.dismissedAt;
    if (elapsed < INSTALL_COOLDOWN_MS) return "cooldown";
  }
  if (!env.supported) return "not-installable";
  if (env.hasDeferredPrompt) return "installable";
  if (env.isIosSafari) return "not-installable"; // installable only via manual Safari instructions
  // A previous dismissal whose cooldown has elapsed, with nothing installable
  // currently offered by the browser.
  if (env.stored.dismissedAt) return "dismissed";
  return "unknown";
}

export function isCooldownActive(stored: InstallStorage, now: number): boolean {
  if (!stored.dismissedAt) return false;
  return now - stored.dismissedAt < INSTALL_COOLDOWN_MS;
}

export function cooldownRemainingMs(stored: InstallStorage, now: number): number {
  if (!stored.dismissedAt) return 0;
  return Math.max(0, INSTALL_COOLDOWN_MS - (now - stored.dismissedAt));
}

/** Should the in-app install popup be shown right now? */
export function shouldShowInstallPopup(input: {
  env: InstallEnvironment;
  popupDelayElapsed: boolean;
  suppressed: boolean;
}): boolean {
  const state = computeInstallState(input.env);
  if (!input.popupDelayElapsed || input.suppressed) return false;
  if (state === "installable") return true;
  // iOS Safari: show manual Add-to-Home-Screen instructions once per cooldown.
  if (state === "not-installable" && input.env.isIosSafari) return true;
  return false;
}

export function markDismissed(storage: Pick<Storage, "getItem" | "setItem"> | null | undefined, now: number): InstallStorage {
  const current = readInstallStorage(storage);
  const next: InstallStorage = { ...current, dismissedAt: now };
  writeInstallStorage(storage, next);
  return next;
}

export function markPermanentlyInstalled(
  storage: Pick<Storage, "getItem" | "setItem"> | null | undefined,
  now: number
): InstallStorage {
  const current = readInstallStorage(storage);
  const next: InstallStorage = { installed: true, installedAt: now };
  writeInstallStorage(storage, next);
  return next;
}
