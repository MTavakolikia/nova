"use client";

import { api } from "@/lib/api";

export interface PushSubscriptionMetadata {
  id: string;
  deviceId: string;
  platform: string;
  browser: string;
  userAgent: string;
  createdAt: string;
  updatedAt: string;
  lastDeliveryAt: string | null;
  lastFailureAt: string | null;
  failureCount: number;
  expiresAt: string | null;
  disabledAt: string | null;
}

export interface PushKeyResponse {
  configured: boolean;
  publicKey: string | null;
}

const DEVICE_KEY = "nova.push.device.v1";

export function deviceId(): string {
  if (typeof window === "undefined") return "unknown-device";
  try {
    const existing = window.localStorage.getItem(DEVICE_KEY);
    if (existing) return existing;
    const generated =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    window.localStorage.setItem(DEVICE_KEY, generated);
    return generated;
  } catch {
    return "unknown-device";
  }
}

export function detectPlatform(userAgent: string): "android" | "ios" | "desktop" | "unknown" {
  if (/android/i.test(userAgent)) return "android";
  if (/iphone|ipad|ipod/i.test(userAgent)) return "ios";
  if (/windows|macintosh|linux|cros/i.test(userAgent)) return "desktop";
  return "unknown";
}

export function detectBrowser(userAgent: string): "chrome" | "edge" | "firefox" | "safari" | "opera" | "samsung" | "unknown" {
  if (/edg\//i.test(userAgent)) return "edge";
  if (/opr\/|opera/i.test(userAgent)) return "opera";
  if (/samsungbrowser/i.test(userAgent)) return "samsung";
  if (/firefox|fxios/i.test(userAgent)) return "firefox";
  if (/chrome|crios/i.test(userAgent)) return "chrome";
  if (/safari/i.test(userAgent)) return "safari";
  return "unknown";
}

/** Convert a URL-safe base64 VAPID public key into the bytes PushManager expects. */
export function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = window.atob(base64);
  const buffer = new ArrayBuffer(raw.length);
  const output = new Uint8Array(buffer);
  for (let i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i);
  return output;
}

async function serviceWorkerRegistration(): Promise<ServiceWorkerRegistration> {
  if (!("serviceWorker" in navigator)) throw new Error("Service workers are not supported in this browser.");
  return navigator.serviceWorker.ready;
}

/** Current browser subscription for this device (if any). */
export async function currentPushSubscription(): Promise<PushSubscription | null> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator) || !("PushManager" in window)) return null;
  try {
    const registration = await serviceWorkerRegistration();
    return await registration.pushManager.getSubscription();
  } catch {
    return null;
  }
}

/**
 * Ensure this browser/device has a PushSubscription registered with the
 * server. The endpoint/keys are posted over the authenticated cookie session;
 * the server stores the capability URL and per-device secrets without ever
 * returning them to clients.
 */
export async function registerPushSubscription(
  publicKey: string,
  previousEndpoint?: string
): Promise<PushSubscriptionMetadata> {
  const registration = await serviceWorkerRegistration();
  let subscription = await registration.pushManager.getSubscription();
  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    });
  }
  const json = subscription.toJSON();
  if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
    throw new Error("The browser returned an incomplete push subscription.");
  }
  const userAgent = typeof navigator !== "undefined" ? navigator.userAgent : "";
  const res = await api.post<{ subscription: PushSubscriptionMetadata }>("/api/push/subscriptions", {
    endpoint: json.endpoint,
    keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
    previousEndpoint,
    deviceId: deviceId(),
    platform: detectPlatform(userAgent),
    browser: detectBrowser(userAgent),
    userAgent: userAgent.slice(0, 400),
    expirationTime: json.expirationTime ?? null,
  });
  return res.subscription;
}

/**
 * Re-register an already granted subscription on page load / visibility
 * changes. This never prompts for permission; it only refreshes metadata and
 * rotates the endpoint when the browser issues a new one.
 */
export async function refreshPushSubscriptionIfGranted(options?: {
  pushEnabled?: boolean;
}): Promise<PushSubscriptionMetadata | null> {
  if (options?.pushEnabled === false) return null;
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return null;
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator) || !("PushManager" in window)) return null;
  const keyRes = await api.get<PushKeyResponse>("/api/push/public-key");
  if (!keyRes.configured || !keyRes.publicKey) return null;
  const existing = await currentPushSubscription();
  if (!existing) {
    // Permission was already granted (e.g. cleared subscription): subscribe without prompting.
    return registerPushSubscription(keyRes.publicKey);
  }
  const json = existing.toJSON();
  if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) return null;
  const userAgent = navigator.userAgent;
  const res = await api.post<{ subscription: PushSubscriptionMetadata }>("/api/push/subscriptions", {
    endpoint: json.endpoint,
    keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
    deviceId: deviceId(),
    platform: detectPlatform(userAgent),
    browser: detectBrowser(userAgent),
    userAgent: userAgent.slice(0, 400),
    expirationTime: json.expirationTime ?? null,
  });
  return res.subscription;
}

export async function unregisterCurrentDevice(): Promise<void> {
  const subscription = await currentPushSubscription();
  if (!subscription) return;
  const endpoint = subscription.endpoint;
  try {
    await api.delete("/api/push/subscriptions", { endpoint });
  } finally {
    await subscription.unsubscribe().catch(() => false);
  }
}

export async function listPushSubscriptions(): Promise<PushSubscriptionMetadata[]> {
  const res = await api.get<{ subscriptions: PushSubscriptionMetadata[] }>("/api/push/subscriptions");
  return res.subscriptions;
}

export async function removePushSubscriptionById(id: string): Promise<void> {
  await api.delete("/api/push/subscriptions", { id });
}

export interface TestPushResult {
  configured: boolean;
  attempted: number;
  delivered: number;
  failed: number;
  skipped: string | null;
}

export async function sendTestPush(): Promise<TestPushResult> {
  return api.post<TestPushResult>("/api/push/test", {});
}
