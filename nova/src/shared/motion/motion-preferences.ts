import {
  MOTION_STORAGE_KEY,
  isDefaultMotionPreferences,
  mergeMotionPreferences,
  sanitizeMotionPreferences,
  type MotionPreferences,
  type MotionPreferencesPatch,
} from "./motion-config";

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function browserStorage(): StorageLike | null {
  try {
    if (typeof window === "undefined") return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

/** Load sanitized preferences from localStorage, or null when absent/invalid. */
export function readStoredMotionPreferences(storage: StorageLike | null = browserStorage()): MotionPreferences | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(MOTION_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    return sanitizeMotionPreferences(parsed);
  } catch {
    return null;
  }
}

/** Persist preferences locally for pre-login and offline-safe behavior. */
export function writeStoredMotionPreferences(
  prefs: MotionPreferences,
  storage: StorageLike | null = browserStorage()
): void {
  if (!storage) return;
  try {
    if (isDefaultMotionPreferences(prefs)) {
      storage.removeItem(MOTION_STORAGE_KEY);
    } else {
      storage.setItem(MOTION_STORAGE_KEY, JSON.stringify(prefs));
    }
  } catch {
    /* storage can be unavailable (private mode/quota); preferences still work in memory */
  }
}

/** Apply a partial patch to stored/local preferences (used by tests and sync). */
export function patchStoredMotionPreferences(
  patch: MotionPreferencesPatch,
  storage: StorageLike | null = browserStorage()
): MotionPreferences {
  const current = readStoredMotionPreferences(storage) ?? sanitizeMotionPreferences({});
  const next = mergeMotionPreferences(current, patch);
  writeStoredMotionPreferences(next, storage);
  return next;
}
