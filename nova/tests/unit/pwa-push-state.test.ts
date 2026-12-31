import { describe, expect, it } from "vitest";
import {
  INSTALL_COOLDOWN_MS,
  INSTALL_STORAGE_KEY,
  computeInstallState,
  isCooldownActive,
  isIosSafari,
  isStandaloneMode,
  markDismissed,
  markPermanentlyInstalled,
  readInstallStorage,
  shouldShowInstallPopup,
  writeInstallStorage,
} from "@/features/pwa/install-state";
import {
  PUSH_PROMPT_COOLDOWN_MS,
  PUSH_PROMPT_STORAGE_KEY,
  canAutoPromptPush,
  permissionOf,
  readPushPromptStorage,
  recordPushDenied,
  recordPushDismissed,
} from "@/features/push-notifications/push-state";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

describe("PWA install state machine", () => {
  const now = Date.UTC(2026, 5, 1);
  const base = {
    supported: true,
    hasDeferredPrompt: true,
    standalone: false,
    isIosSafari: false,
    stored: {},
    now,
  };

  it("resolves every documented state", () => {
    expect(computeInstallState({ ...base, hasDeferredPrompt: false })).toBe("unknown");
    expect(computeInstallState(base)).toBe("installable");
    expect(computeInstallState({ ...base, supported: false })).toBe("not-installable");
    expect(computeInstallState({ ...base, standalone: true })).toBe("installed");
    expect(computeInstallState({ ...base, stored: { installed: true } })).toBe("installed");
    expect(computeInstallState({ ...base, stored: { dismissedAt: now - 1000 } })).toBe("cooldown");
    // After the cooldown elapses the app is installable again when the browser offers a prompt.
    expect(
      computeInstallState({ ...base, stored: { dismissedAt: now - INSTALL_COOLDOWN_MS - 1 } })
    ).toBe("installable");
    expect(
      computeInstallState({
        ...base,
        hasDeferredPrompt: false,
        stored: { dismissedAt: now - INSTALL_COOLDOWN_MS - 1 },
      })
    ).toBe("dismissed");
  });

  it("applies a 5-day dismissal cooldown and persists device-local state", () => {
    const storage = memoryStorage();
    const dismissed = markDismissed(storage, now);
    expect(dismissed.dismissedAt).toBe(now);
    expect(isCooldownActive(readInstallStorage(storage), now + INSTALL_COOLDOWN_MS - 1)).toBe(true);
    expect(isCooldownActive(readInstallStorage(storage), now + INSTALL_COOLDOWN_MS)).toBe(false);
    expect(readInstallStorage(storage).dismissedAt).toBe(now);
  });

  it("permanently stops after install and overrides earlier dismissal", () => {
    const storage = memoryStorage();
    markDismissed(storage, now);
    markPermanentlyInstalled(storage, now + 500);
    const stored = readInstallStorage(storage);
    expect(stored.installed).toBe(true);
    expect(computeInstallState({ ...base, stored })).toBe("installed");
  });

  it("detects iOS Safari and standalone display", () => {
    expect(isIosSafari("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1")).toBe(true);
    expect(isIosSafari("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 CriOS/120 Mobile/15E148 Safari/604.1")).toBe(false);
    expect(isIosSafari("Mozilla/5.0 (Windows NT 10.0) Chrome/120 Safari/537.36")).toBe(false);
    expect(isStandaloneMode(true, false)).toBe(true);
    expect(isStandaloneMode(false, true)).toBe(true);
    expect(isStandaloneMode(false, false)).toBe(false);
  });

  it("suppresses install popup until delay passed and not during active conversation", () => {
    const storage = memoryStorage();
    markDismissed(storage, now);
    const env = { ...base, stored: {} };
    expect(shouldShowInstallPopup({ env, popupDelayElapsed: false, suppressed: false })).toBe(false);
    expect(shouldShowInstallPopup({ env, popupDelayElapsed: true, suppressed: true })).toBe(false);
    expect(shouldShowInstallPopup({ env, popupDelayElapsed: true, suppressed: false })).toBe(true);
    const cooldownEnv = { ...base, stored: { dismissedAt: now - 1000 } };
    expect(shouldShowInstallPopup({ env: cooldownEnv, popupDelayElapsed: true, suppressed: false })).toBe(false);
    const iosEnv = { ...base, hasDeferredPrompt: false, isIosSafari: true };
    expect(shouldShowInstallPopup({ env: iosEnv, popupDelayElapsed: true, suppressed: false })).toBe(true);
  });

  it("tolerates corrupt storage", () => {
    const storage = memoryStorage();
    storage.setItem(INSTALL_STORAGE_KEY, "not-json");
    expect(readInstallStorage(storage)).toEqual({});
    writeInstallStorage(storage, { installed: true });
    expect(readInstallStorage(storage).installed).toBe(true);
  });
});

describe("Web Push pre-permission prompt state", () => {
  const now = Date.UTC(2026, 5, 1);
  const base = {
    supported: true,
    configured: true,
    permission: "default" as const,
    storage: {},
    now,
    pushEnabled: true,
  };

  it("only auto-prompts for default permission when configured and supported", () => {
    expect(canAutoPromptPush(base)).toBe(true);
    expect(canAutoPromptPush({ ...base, supported: false })).toBe(false);
    expect(canAutoPromptPush({ ...base, configured: false })).toBe(false);
    expect(canAutoPromptPush({ ...base, permission: "granted" })).toBe(false);
    expect(canAutoPromptPush({ ...base, permission: "denied" })).toBe(false);
    expect(canAutoPromptPush({ ...base, pushEnabled: false })).toBe(false);
  });

  it("records a 7-day cooldown after Maybe later and never auto-repeats during it", () => {
    const storage = memoryStorage();
    const dismissedAt = Date.now();
    recordPushDismissed(storage, dismissedAt);
    expect(readPushPromptStorage(storage).dismissedAt).toBe(dismissedAt);
    expect(
      canAutoPromptPush({ ...base, now: dismissedAt + 1000, storage: readPushPromptStorage(storage) })
    ).toBe(false);
    expect(
      canAutoPromptPush({
        ...base,
        now: dismissedAt + PUSH_PROMPT_COOLDOWN_MS + 1,
        storage: readPushPromptStorage(storage),
      })
    ).toBe(true);
    expect(storage.getItem(PUSH_PROMPT_STORAGE_KEY)).toBeTruthy();
  });

  it("permanently stops automatic prompting after a denial", () => {
    const storage = memoryStorage();
    recordPushDenied(storage, now);
    const stored = readPushPromptStorage(storage);
    expect(stored.permanentlyDismissed).toBe(true);
    expect(canAutoPromptPush({ ...base, now: now + PUSH_PROMPT_COOLDOWN_MS * 10, storage: stored })).toBe(false);
  });

  it("maps unsupported browsers to unsupported permission", () => {
    expect(permissionOf({ supported: false })).toBe("unsupported");
    expect(permissionOf({ supported: true, permission: "granted" })).toBe("granted");
    expect(permissionOf({ supported: true })).toBe("default");
  });
});
