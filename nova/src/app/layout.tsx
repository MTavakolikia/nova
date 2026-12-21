import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Nova — Secure messaging with AI",
  description:
    "Nova is a secure messenger with private chats, groups, channels and a deeply integrated AI assistant.",
  robots: { index: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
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
      </head>
      <body>{children}</body>
    </html>
  );
}
