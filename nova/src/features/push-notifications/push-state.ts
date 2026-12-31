/**
 * Device-local Web Push prompt state and pure decision helpers.
 *
 * Browser notification permission is owned by the browser; the pre-permission
 * popup state is device-local (never synced to account preferences).
 */
export type PushPermission = NotificationPermission | "unsupported";

export const PUSH_PROMPT_STORAGE_KEY = "nova.push.prompt.v1";
export const PUSH_PROMPT_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;
export const PUSH_PROMPT_DELAY_MS = 18_000;

export interface PushPromptStorage {
  dismissedAt?: number;
  deniedAt?: number;
  permanentlyDismissed?: boolean;
}

export function readPushPromptStorage(
  storage: Pick<Storage, "getItem"> | null | undefined
): PushPromptStorage {
  if (!storage) return {};
  try {
    const raw = storage.getItem(PUSH_PROMPT_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const value = parsed as Record<string, unknown>;
    return {
      dismissedAt: typeof value.dismissedAt === "number" ? value.dismissedAt : undefined,
      deniedAt: typeof value.deniedAt === "number" ? value.deniedAt : undefined,
      permanentlyDismissed: value.permanentlyDismissed === true ? true : undefined,
    };
  } catch {
    return {};
  }
}

export function writePushPromptStorage(
  storage: Pick<Storage, "setItem"> | null | undefined,
  next: PushPromptStorage
): void {
  if (!storage) return;
  try {
    storage.setItem(PUSH_PROMPT_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Private mode / storage quota: ignore, state remains in-memory.
  }
}

export function recordPushDismissed(storage: Pick<Storage, "getItem" | "setItem"> | null | undefined, now: number): PushPromptStorage {
  const current = readPushPromptStorage(storage);
  const next: PushPromptStorage = { ...current, dismissedAt: now };
  writePushPromptStorage(storage, next);
  return next;
}

export function recordPushDenied(storage: Pick<Storage, "getItem" | "setItem"> | null | undefined, now: number): PushPromptStorage {
  const current = readPushPromptStorage(storage);
  const next: PushPromptStorage = { ...current, deniedAt: now, permanentlyDismissed: true };
  writePushPromptStorage(storage, next);
  return next;
}

export function permissionOf(env: { supported: boolean; permission?: NotificationPermission }): PushPermission {
  if (!env.supported) return "unsupported";
  return env.permission ?? "default";
}

export interface AutoPromptInput {
  supported: boolean;
  configured: boolean;
  permission: PushPermission;
  storage: PushPromptStorage;
  now: number;
  /** The account has push enabled (or has not explicitly disabled it). */
  pushEnabled: boolean;
}

/**
 * Decide whether the pre-permission popup may open automatically.
 * - Only while permission is still "default" (never after granted/denied).
 * - Never after an explicit denial (browser or local state).
 * - Respects a device-local cooldown after "Maybe later"/close.
 * - Never opens when push is not configured on the server.
 */
export function canAutoPromptPush(input: AutoPromptInput): boolean {
  if (!input.supported || !input.configured) return false;
  if (input.permission !== "default") return false;
  if (!input.pushEnabled) return false;
  if (input.storage.permanentlyDismissed || input.storage.deniedAt) return false;
  if (input.storage.dismissedAt) {
    const elapsed = input.now - input.storage.dismissedAt;
    if (elapsed >= 0 && elapsed < PUSH_PROMPT_COOLDOWN_MS) return false;
  }
  return true;
}

export function pushSupport(): { supported: boolean; reason: string | null } {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return { supported: false, reason: "unavailable" };
  }
  if (!("Notification" in window)) return { supported: false, reason: "Notification API is not available in this browser." };
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
    return { supported: false, reason: "Web Push is not supported in this browser." };
  }
  if (typeof window.isSecureContext === "boolean" && !window.isSecureContext) {
    return { supported: false, reason: "Notifications require a secure (HTTPS) connection." };
  }
  return { supported: true, reason: null };
}
