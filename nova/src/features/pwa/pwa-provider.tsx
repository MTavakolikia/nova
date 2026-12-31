"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Download, RefreshCw, Share, Smartphone, WifiOff, X } from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/primitives";
import { useInstallActivityStore } from "./install-store";
import {
  INSTALL_PROMPT_DELAY_MS,
  computeInstallState,
  isIosSafari,
  isStandaloneMode,
  markDismissed,
  markPermanentlyInstalled,
  readInstallStorage,
  shouldShowInstallPopup,
  type InstallState,
  type InstallStorage,
} from "./install-state";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

declare global {
  interface Window {
    __novaDeferredInstallPrompt?: BeforeInstallPromptEvent | null;
  }
}

export interface PwaContextValue {
  installState: InstallState;
  updateReady: boolean;
  offline: boolean;
  applyUpdate: () => void;
}

/**
 * Global PWA lifecycle provider:
 * - registers the single `/sw.js` service worker
 * - tracks offline/online state
 * - detects waiting updates and exposes an explicit "Update now" action
 * - captures `beforeinstallprompt` / `appinstalled`
 * - shows the "Get the full Nova experience" popup only after a first-load
 *   delay, never during an active conversation/typing/dialog, and respects
 *   the device-local 5-day dismiss cooldown + permanent stop after install.
 */
export function PwaProvider({ children }: { children: React.ReactNode }) {
  const [stored, setStored] = useState<InstallStorage>({});
  const [hasPrompt, setHasPrompt] = useState(false);
  const [standalone, setStandalone] = useState(false);
  const [iosSafari, setIosSafari] = useState(false);
  const [state, setState] = useState<InstallState>("unknown");
  const [popupVisible, setPopupVisible] = useState(false);
  const [updateReady, setUpdateReady] = useState(false);
  const [offline, setOffline] = useState(false);
  const [appStartedAt, setAppStartedAt] = useState<number>(() => Date.now());
  const [reloadingForUpdate, setReloadingForUpdate] = useState(false);
  const promptRef = useRef<BeforeInstallPromptEvent | null>(null);
  const waitingWorkerRef = useRef<ServiceWorker | null>(null);
  const conversationActive = useInstallActivityStore((s) => s.conversationActive);
  const typing = useInstallActivityStore((s) => s.typing);

  // Register service worker exactly once + track update waiting worker.
  useEffect(() => {
    if (typeof window === "undefined") return;
    setAppStartedAt(Date.now());
    const listeners: Array<() => void> = [];
    const on = <K extends keyof WindowEventMap>(target: Window, type: K, fn: (ev: WindowEventMap[K]) => void) => {
      target.addEventListener(type, fn);
      listeners.push(() => target.removeEventListener(type, fn));
    };

    if ("serviceWorker" in navigator) {
      const hadController = Boolean(navigator.serviceWorker.controller);
      navigator.serviceWorker
        .register("/sw.js", { scope: "/" })
        .then((registration) => {
          const watchWaiting = (worker: ServiceWorker | null) => {
            if (worker && hadController) {
              waitingWorkerRef.current = worker;
              setUpdateReady(true);
            }
          };
          if (registration.waiting && hadController) watchWaiting(registration.waiting);
          registration.addEventListener("updatefound", () => {
            const installing = registration.installing;
            if (!installing) return;
            installing.addEventListener("statechange", () => {
              if (installing.state === "installed" && navigator.serviceWorker.controller) {
                watchWaiting(registration.waiting ?? installing);
              }
            });
          });
        })
        .catch(() => {
          // Registration failures (private mode/unsupported) must not break the app.
        });

      const onControllerChange = () => {
        if (waitingWorkerRef.current || reloadingForUpdate) {
          window.location.reload();
        }
      };
      navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);
      listeners.push(() => navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange));

      const onSwMessage = (event: MessageEvent) => {
        const data = event.data as { type?: string; url?: string } | undefined;
        if (data?.type === "NOTIFICATION_CLICK" && data.url && data.url.startsWith("/")) {
          window.location.assign(data.url);
        }
      };
      navigator.serviceWorker.addEventListener("message", onSwMessage);
      listeners.push(() => navigator.serviceWorker.removeEventListener("message", onSwMessage));
    }

    const media = window.matchMedia("(display-mode: standalone)");
    const nav = navigator as Navigator & { standalone?: boolean };
    setStandalone(isStandaloneMode(media.matches, nav.standalone === true));
    setIosSafari(isIosSafari(navigator.userAgent, navigator.maxTouchPoints ?? 0, navigator.platform ?? ""));
    setOffline(!navigator.onLine);
    setStored(readInstallStorage(window.localStorage));

    const onBeforeInstall = (event: Event) => {
      event.preventDefault();
      const promptEvent = event as BeforeInstallPromptEvent;
      promptRef.current = promptEvent;
      window.__novaDeferredInstallPrompt = promptEvent;
      setHasPrompt(true);
      setState((prev) => (prev === "installed" ? prev : "installable"));
    };
    const onAppInstalled = () => {
      promptRef.current = null;
      window.__novaDeferredInstallPrompt = null;
      const next = markPermanentlyInstalled(window.localStorage, Date.now());
      setStored(next);
      setHasPrompt(false);
      setPopupVisible(false);
      setState("installed");
    };
    const onOnline = () => setOffline(false);
    const onOffline = () => setOffline(true);
    const onDisplayChange = () => {
      setStandalone(isStandaloneMode(media.matches, nav.standalone === true));
    };

    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    window.addEventListener("appinstalled", onAppInstalled);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    media.addEventListener?.("change", onDisplayChange);
    // Re-check if an event fired before hydration (captured by boot script).
    if (window.__novaDeferredInstallPrompt && !promptRef.current) {
      promptRef.current = window.__novaDeferredInstallPrompt;
      setHasPrompt(true);
    }
    listeners.push(() => window.removeEventListener("beforeinstallprompt", onBeforeInstall));
    listeners.push(() => window.removeEventListener("appinstalled", onAppInstalled));
    listeners.push(() => window.removeEventListener("online", onOnline));
    listeners.push(() => window.removeEventListener("offline", onOffline));
    listeners.push(() => media.removeEventListener?.("change", onDisplayChange));
    return () => {
      for (const off of listeners) off();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Derive install state from env + device-local storage.
  useEffect(() => {
    const supported = typeof window !== "undefined" && ("serviceWorker" in navigator || "BeforeInstallPromptEvent" in window);
    const next = computeInstallState({
      supported: supported || iosSafari,
      hasDeferredPrompt: hasPrompt,
      standalone,
      isIosSafari: iosSafari,
      stored,
      now: Date.now(),
    });
    setState(next);
  }, [hasPrompt, standalone, iosSafari, stored]);

  // Recompute state after cooldown expires.
  useEffect(() => {
    if (state !== "cooldown") return;
    const timer = setInterval(() => {
      setState(
        computeInstallState({
          supported: typeof window !== "undefined" && "serviceWorker" in navigator,
          hasDeferredPrompt: Boolean(promptRef.current),
          standalone: isStandaloneMode(
            window.matchMedia("(display-mode: standalone)").matches,
            (navigator as Navigator & { standalone?: boolean }).standalone === true
          ),
          isIosSafari: iosSafari,
          stored: readInstallStorage(window.localStorage),
          now: Date.now(),
        })
      );
    }, 60_000);
    return () => clearInterval(timer);
  }, [state, iosSafari]);

  const evaluatePopup = useCallback(() => {
    if (typeof window === "undefined") return;
    if (window.location.pathname !== "/app") return;
    const mediaStandalone = window.matchMedia("(display-mode: standalone)").matches;
    const nav = navigator as Navigator & { standalone?: boolean };
    const currentStored = readInstallStorage(window.localStorage);
    const currentIos = isIosSafari(navigator.userAgent, navigator.maxTouchPoints ?? 0, navigator.platform ?? "");
    const env = {
      supported: "serviceWorker" in navigator,
      hasDeferredPrompt: Boolean(promptRef.current) || hasPrompt,
      standalone: isStandaloneMode(mediaStandalone, nav.standalone === true),
      isIosSafari: currentIos,
      stored: currentStored,
      now: Date.now(),
    };
    const elapsed = Date.now() - appStartedAt;
    const activeEl = document.activeElement;
    const editing =
      activeEl instanceof HTMLInputElement ||
      activeEl instanceof HTMLTextAreaElement ||
      (activeEl instanceof HTMLElement && activeEl.isContentEditable);
    const dialogOpen = document.querySelector('[role="dialog"][aria-modal="true"]') !== null;
    const suppressed = conversationActive || typing || editing || dialogOpen;
    const shouldShow = shouldShowInstallPopup({
      env,
      popupDelayElapsed: elapsed >= INSTALL_PROMPT_DELAY_MS,
      suppressed,
    });
    setStored(currentStored);
    setPopupVisible(shouldShow);
  }, [appStartedAt, conversationActive, hasPrompt, typing]);

  // Evaluate after the first-load delay and on relevant activity changes.
  useEffect(() => {
    const elapsed = Date.now() - appStartedAt;
    const remaining = Math.max(0, INSTALL_PROMPT_DELAY_MS - elapsed);
    const timer = setTimeout(evaluatePopup, remaining);
    return () => clearTimeout(timer);
  }, [appStartedAt, evaluatePopup]);

  useEffect(() => {
    const onFocus = () => evaluatePopup();
    window.addEventListener("focus", onFocus);
    window.addEventListener("beforeinstallprompt", evaluatePopup);
    window.addEventListener("appinstalled", evaluatePopup);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("beforeinstallprompt", evaluatePopup);
      window.removeEventListener("appinstalled", evaluatePopup);
    };
  }, [evaluatePopup]);

  // Never leave the popup open during an active conversation/typing/dialog.
  useEffect(() => {
    if ((conversationActive || typing) && popupVisible) setPopupVisible(false);
  }, [conversationActive, typing, popupVisible]);

  async function handleInstall() {
    const promptEvent = promptRef.current;
    if (!promptEvent) {
      // iOS / manual instructions stay visible until the user closes.
      return;
    }
    try {
      await promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      promptRef.current = null;
      window.__novaDeferredInstallPrompt = null;
      setHasPrompt(false);
      if (choice.outcome === "accepted") {
        const next = markPermanentlyInstalled(window.localStorage, Date.now());
        setStored(next);
        setPopupVisible(false);
        setState("installed");
      } else {
        const next = markDismissed(window.localStorage, Date.now());
        setStored(next);
        setPopupVisible(false);
        setState("cooldown");
      }
    } catch {
      setPopupVisible(false);
    }
  }

  function handleMaybeLater() {
    const next = markDismissed(window.localStorage, Date.now());
    setStored(next);
    setPopupVisible(false);
    setState("cooldown");
  }

  function applyUpdate() {
    const waiting = waitingWorkerRef.current;
    if (!waiting) {
      window.location.reload();
      return;
    }
    setReloadingForUpdate(true);
    waiting.postMessage({ type: "SKIP_WAITING" });
    // Fallback if controllerchange does not fire in this browser.
    setTimeout(() => window.location.reload(), 1500);
  }

  const manualIos = iosSafari && !standalone;

  return (
    <>
      {children}
      <div className="pointer-events-none fixed inset-x-0 bottom-[calc(4.75rem+env(safe-area-inset-bottom,0px))] z-[75] flex flex-col items-center gap-2 px-3 md:bottom-[calc(1rem+env(safe-area-inset-bottom,0px))]">
        {offline && (
          <div
            role="status"
            aria-live="polite"
            className="pointer-events-auto flex w-full max-w-sm items-center gap-2 rounded-2xl border border-amber-500/30 bg-app px-3 py-2 text-xs text-main shadow-lg"
          >
            <WifiOff className="h-4 w-4 shrink-0 text-amber-500" aria-hidden="true" />
            <span>You&apos;re offline. Showing cached content; messages will send when you reconnect.</span>
          </div>
        )}
        {updateReady && (
          <div
            role="status"
            aria-live="polite"
            className="pointer-events-auto flex w-full max-w-sm items-center gap-2 rounded-2xl border border-app bg-app px-3 py-2 text-xs text-main shadow-lg"
          >
            <RefreshCw className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
            <span className="min-w-0 flex-1">A new version of Nova is available.</span>
            <Button size="sm" variant="primary" onClick={applyUpdate} disabled={reloadingForUpdate}>
              Update now
            </Button>
          </div>
        )}
      </div>

      <Modal
        open={popupVisible}
        onClose={handleMaybeLater}
        label="Install Nova app"
        panelClassName="motion-pwa-popup max-w-sm overflow-hidden p-5"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/icons/icon-192.png" alt="Nova" className="h-12 w-12 rounded-2xl shadow-sm" />
            <div>
              <h2 className="text-base font-semibold text-main">Get the full Nova experience</h2>
              <p className="mt-0.5 text-xs text-secondary">Install Nova for quick access from your home screen or dock.</p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleMaybeLater}
            aria-label="Close install prompt"
            className="rounded-lg p-1 text-secondary hover:bg-tertiary hover:text-main"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {manualIos ? (
          <div className="mt-4 space-y-3">
            <div className="nova-push-permission-note space-y-2">
              <p className="font-medium text-main">Install Nova on your iPhone or iPad</p>
              <ol className="list-decimal space-y-1 ps-4">
                <li className="flex items-center gap-1.5">
                  <Share className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> Tap the Share button in Safari.
                </li>
                <li>Scroll down and choose <span className="font-medium text-main">Add to Home Screen</span>.</li>
                <li>Tap <span className="font-medium text-main">Add</span> to finish.</li>
              </ol>
            </div>
            <div className="flex items-center justify-center gap-1.5 text-[11px] text-secondary">
              <Smartphone className="h-3.5 w-3.5" aria-hidden="true" /> Nova opens in its own full-screen window.
            </div>
            <Button variant="secondary" className="w-full" onClick={handleMaybeLater}>
              Maybe later
            </Button>
          </div>
        ) : (
          <>
            <p className="mt-4 text-sm leading-relaxed text-secondary">
              Install Nova for faster launch, standalone window and reliable notifications. You can uninstall it anytime from your browser or device settings.
            </p>
            <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button variant="ghost" onClick={handleMaybeLater}>
                Maybe later
              </Button>
              <Button variant="primary" icon={<Download className="h-4 w-4" aria-hidden="true" />} onClick={() => void handleInstall()}>
                Install app
              </Button>
            </div>
          </>
        )}
      </Modal>
    </>
  );
}
