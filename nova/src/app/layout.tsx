import type { Metadata, Viewport } from "next";
import { MotionProvider } from "@/shared/motion";
import { buildMotionBootScript } from "@/shared/motion/motion-config";
import { AppearanceProvider } from "@/shared/appearance";
import { buildAppearanceBootScript } from "@/shared/appearance/appearance";
import { ToastViewport } from "@/components/ui/primitives";
import { PwaProvider } from "@/features/pwa/pwa-provider";
import "./globals.css";

const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? process.env.APP_URL ?? "http://localhost:3000";

export const metadata: Metadata = {
  metadataBase: new URL(APP_URL),
  title: "Nova - Secure messaging with a consent-first AI assistant",
  description:
    "Nova is a self-hosted realtime messenger with private chats, groups, channels, folders, media, Persian RTL and an opt-in AI assistant that never sends messages for you.",
  applicationName: "Nova",
  manifest: "/manifest.webmanifest",
  keywords: ["messenger", "realtime", "chat", "self-hosted", "AI assistant", "Persian", "RTL"],
  icons: {
    icon: [
      { url: "/icons/favicon-32.png", sizes: "32x32", type: "image/png" },
      { url: "/favicon.svg", type: "image/svg+xml" },
    ],
    apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "Nova",
  },
  formatDetection: { telephone: false },
  openGraph: {
    type: "website",
    siteName: "Nova",
    title: "Nova - Secure messaging with a consent-first AI assistant",
    description:
      "Private chats, groups, channels and media with an opt-in AI assistant. Self-hosted, auditable and RTL-ready.",
  },
  twitter: {
    card: "summary",
    title: "Nova - Secure messaging with a consent-first AI assistant",
    description:
      "Private chats, groups, channels and media with an opt-in AI assistant. Self-hosted, auditable and RTL-ready.",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#17212b" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" dir="ltr" suppressHydrationWarning>
      <head>
        <script
          // Apply saved theme before first paint to avoid FOUC
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var m=document.cookie.match(/(?:^|; )nova_theme=(light|dark|system)/);var t=m?m[1]:"system";var dark=t==="dark"||(t==="system"&&window.matchMedia("(prefers-color-scheme: dark)").matches);if(dark)document.documentElement.classList.add("dark");var l=document.cookie.match(/(?:^|; )nova_locale=(en|fa)/);if(l){document.documentElement.lang=l[1];document.documentElement.dir=l[1]==="fa"?"rtl":"ltr";}}catch(e){}})();`,
          }}
        />
        <script
          // Capture the install prompt before hydration so early events are not lost.
          dangerouslySetInnerHTML={{
            __html: `(function(){try{window.addEventListener("beforeinstallprompt",function(e){e.preventDefault();window.__novaDeferredInstallPrompt=e;});}catch(e){}})();`,
          }}
        />
        <script dangerouslySetInnerHTML={{ __html: buildMotionBootScript() }} />
        <script dangerouslySetInnerHTML={{ __html: buildAppearanceBootScript() }} />
      </head>
      <body>
        <MotionProvider>
          <AppearanceProvider>
            <PwaProvider>
              {children}
              <ToastViewport />
            </PwaProvider>
          </AppearanceProvider>
        </MotionProvider>
      </body>
    </html>
  );
}
