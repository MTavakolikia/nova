/* Nova Messenger service worker — single registration at scoped root. */
const VERSION = "nova-v1";
const STATIC_CACHE = `${VERSION}-static`;
const OFFLINE_URL = "/offline.html";
const PRECACHE = [
  OFFLINE_URL,
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-512.png",
  "/icons/apple-touch-icon.png",
  "/icons/favicon-32.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(STATIC_CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .catch(() => undefined)
  );
  // Do not auto-activate: the page shows an explicit "Update available" banner.
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith("nova-") && key !== STATIC_CACHE)
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener("message", (event) => {
  const data = event.data || {};
  if (data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
  if (data.type === "GET_VERSION" && event.ports && event.ports[0]) {
    event.ports[0].postMessage({ version: VERSION });
  }
});

function isCacheableStatic(url) {
  if (url.origin !== self.location.origin) return false;
  if (url.pathname.startsWith("/api/")) return false;
  if (url.pathname.startsWith("/_next/static/")) return true;
  if (url.pathname.startsWith("/icons/")) return true;
  if (url.pathname === "/manifest.webmanifest" || url.pathname === "/offline.html") return true;
  return false;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Never intercept authentication/API/realtime traffic.
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/ws")) return;

  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          return await fetch(request);
        } catch {
          const cache = await caches.open(STATIC_CACHE);
          const offline = await cache.match(OFFLINE_URL);
          return offline || new Response("You are offline", { status: 503, headers: { "content-type": "text/plain" } });
        }
      })()
    );
    return;
  }

  if (isCacheableStatic(url)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(STATIC_CACHE);
        const cached = await cache.match(request);
        if (cached) return cached;
        try {
          const response = await fetch(request);
          if (response && response.ok && response.type === "basic") {
            cache.put(request, response.clone()).catch(() => undefined);
          }
          return response;
        } catch {
          return cached || new Response("", { status: 504 });
        }
      })()
    );
  }
});

// ---------------------------------------------------------------------------
// Web Push
// ---------------------------------------------------------------------------

self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { title: "Nova", body: event.data ? event.data.text() : "You have a new notification" };
  }
  const title = payload.title || "Nova";
  const conversationId = payload.conversationId || payload.data?.conversationId;
  const data = {
    url: payload.url || (conversationId ? `/app?chat=${encodeURIComponent(conversationId)}` : "/app"),
    conversationId: conversationId || null,
    messageId: payload.messageId || payload.data?.messageId || null,
    tag: payload.tag || (conversationId ? `conversation-${conversationId}` : "nova-notification"),
    sound: payload.sound !== false && payload.data?.sound !== false,
  };
  const options = {
    body: payload.body || "You have a new message",
    icon: "/icons/icon-192.png",
    badge: "/icons/favicon-32.png",
    tag: data.tag,
    renotify: Boolean(data.conversationId),
    data,
    silent: payload.silent === true || data.sound === false,
    timestamp: Date.now(),
    actions: [{ action: "open", title: "Open" }],
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  let target = "/app";
  try {
    target = data.url || (data.conversationId ? `/app?chat=${encodeURIComponent(data.conversationId)}` : "/app");
    // Only same-origin navigations are allowed from notification clicks.
    const parsed = new URL(target, self.location.origin);
    if (parsed.origin !== self.location.origin) target = "/app";
    else target = parsed.pathname + parsed.search + parsed.hash;
  } catch {
    target = "/app";
  }
  event.waitUntil(
    (async () => {
      const clientList = await clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of clientList) {
        if (new URL(client.url).origin !== self.location.origin) continue;
        try {
          await client.focus();
          if ("navigate" in client) {
            await client.navigate(target);
          } else {
            client.postMessage({ type: "NOTIFICATION_CLICK", url: target, data });
          }
          return;
        } catch {
          // Fall through and try the next client / open a new window.
        }
      }
      await clients.openWindow(target);
    })()
  );
});

function base64UrlToUint8Array(value) {
  const padding = "=".repeat((4 - (value.length % 4)) % 4);
  const base64 = (value + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function arrayBufferToBase64Url(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      try {
        const oldEndpoint = event.oldSubscription ? event.oldSubscription.endpoint : "";
        let sub = event.newSubscription;
        if (!sub) {
          const keyRes = await fetch("/api/push/public-key", { credentials: "include" });
          if (!keyRes.ok) return;
          const info = await keyRes.json();
          if (!info || !info.configured || !info.publicKey) return;
          sub = await self.registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: base64UrlToUint8Array(info.publicKey),
          });
        }
        const json = sub.toJSON();
        const platform =
          /android/i.test(navigator.userAgent) ? "android" : /iphone|ipad|ipod/i.test(navigator.userAgent) ? "ios" : "desktop";
        const browser = /edg\//i.test(navigator.userAgent) ? "edge" : /chrome\//i.test(navigator.userAgent) ? "chrome" : /firefox\//i.test(navigator.userAgent) ? "firefox" : "safari";
        const deviceId = `sw-${platform}-${browser}-${arrayBufferToBase64Url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(navigator.userAgent))).slice(0, 12)}`;
        await fetch("/api/push/subscriptions", {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            endpoint: json.endpoint,
            keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
            previousEndpoint: oldEndpoint || undefined,
            deviceId,
            platform,
            browser,
            userAgent: navigator.userAgent.slice(0, 300),
          }),
        });
      } catch {
        // Best effort; the next foreground sync re-registers the subscription.
      }
    })()
  );
});
