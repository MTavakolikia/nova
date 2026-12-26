"use client";

import { useEffect } from "react";
import {
  ArrowRight,
  Bookmark,
  Bot,
  CheckCheck,
  Folder,
  KeyRound,
  Languages,
  Megaphone,
  MessageSquare,
  Moon,
  Palette,
  Paperclip,
  Pin,
  Search,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Users,
} from "lucide-react";
import { LoginScreen } from "@/features/auth/login-screen";
import { useSessionStore, applyTheme } from "@/stores/session-store";
import { cn } from "@/lib/utils";

type Copy = {
  nav: { features: string; security: string; ai: string; signIn: string };
  badge: string;
  h1: string;
  lead: string;
  ctaPrimary: string;
  ctaSecondary: string;
  previewLabel: string;
  loginHeading: string;
  loginSub: string;
  featuresTitle: string;
  featuresLead: string;
  features: Array<{ icon: typeof MessageSquare; title: string; body: string }>;
  motionTitle: string;
  motionLead: string;
  motionPoints: string[];
  aiTitle: string;
  aiLead: string;
  aiPoints: string[];
  securityTitle: string;
  securityLead: string;
  securityPoints: Array<{ icon: typeof ShieldCheck; title: string; body: string }>;
  honestyTitle: string;
  honestyBody: string;
  footer: string;
  mock: {
    folder: string;
    chats: Array<{ name: string; snippet: string; time: string; unread?: number }>;
    chatTitle: string;
    online: string;
    messages: Array<{ own?: boolean; text: string }>;
    placeholder: string;
    aiName: string;
    aiHint: string;
  };
};

const COPY: { en: Copy; fa: Copy } = {
  en: {
    nav: { features: "Features", security: "Security", ai: "AI assistant", signIn: "Sign in" },
    badge: "Self-hosted realtime messaging",
    h1: "Messaging that keeps pace with your team — with AI you explicitly control.",
    lead:
      "Nova brings private chats, groups, channels, folders and media together with a consent-first AI assistant. Built as a single, auditable Node.js + Next.js codebase you can run yourself.",
    ctaPrimary: "Open Nova",
    ctaSecondary: "See what is inside",
    previewLabel: "Product preview",
    loginHeading: "Welcome back",
    loginSub: "Sign in to your Nova workspace",
    featuresTitle: "Everything a modern messenger needs",
    featuresLead:
      "Practical features implemented in this codebase — no placeholders, no invented benchmarks.",
    features: [
      { icon: MessageSquare, title: "Realtime conversations", body: "Private chats, groups and broadcast channels over WebSockets with delivery and read receipts." },
      { icon: Folder, title: "Organize your way", body: "Pin chats, archive them, sort them into folders and find anything with message and people search." },
      { icon: Paperclip, title: "Rich media", body: "Drag-in attachments with upload progress and cancellation, image lightbox with zoom, and file downloads." },
      { icon: Users, title: "Groups and invites", body: "Member roles, invite links, slow mode, message pinning and reporting." },
      { icon: Languages, title: "English and Persian", body: "Full right-to-left layout support for Persian, plus light, dark and system themes." },
      { icon: Palette, title: "Personal appearance", body: "Custom accent colors, compact message density and adjustable font size, synced to your account." },
      { icon: SlidersHorizontal, title: "Animation Control Center", body: "Full, Balanced, Minimal or No Animations — with independent controls for messaging, navigation, interface, decorative, media and AI motion." },
      { icon: KeyRound, title: "Account security", body: "TOTP two-factor authentication, session management, email verification and password reset flows." },
    ],
    motionTitle: "Motion that respects you",
    motionLead:
      "Nova's centralized animation engine adapts to your device and your preferences. Choose a global mode, override any category, and changes apply instantly — no reload required.",
    motionPoints: [
      "Follows your operating system's reduced-motion preference automatically",
      "Independent controls for messaging, navigation, interface, decorative, media and AI animations",
      "Decorative effects pause in hidden tabs and never block functional feedback",
      "Synced to your account so every device feels the same",
    ],
    aiTitle: "An AI workspace that asks first",
    aiLead:
      "The AI assistant is provider-agnostic and opt-in. It never sends a message for you, and every tool call is authorized on the server.",
    aiPoints: [
      "Explicit consent before any message content is sent to an AI provider",
      "Streaming responses with stop control and per-user daily token limits",
      "Contextual actions: rewrite, fix grammar, translate, summarize and suggest replies",
      "Every AI result is shown as a preview — you choose when to insert, replace or copy it",
    ],
    securityTitle: "Built with security as a default",
    securityLead: "Server-side authorization, audited actions and defensive defaults are part of the core design.",
    securityPoints: [
      { icon: ShieldCheck, title: "Server-side checks", body: "Membership and role checks run on the server for every conversation, message and admin action." },
      { icon: KeyRound, title: "Session control", body: "Sessions and live WebSocket connections are revoked together on logout or password change." },
      { icon: Sparkles, title: "Audited AI tools", body: "Allowlisted tools, bounded inputs, strict schemas and audit logging for sensitive operations." },
    ],
    honestyTitle: "Straightforward about encryption",
    honestyBody:
      "Nova encrypts traffic in transit when deployed behind HTTPS and stores passwords with Argon2id. It is not end-to-end encrypted — server-side features such as search, AI and moderation require server access to message data.",
    footer: "Nova — self-hosted messenger with a consent-first AI assistant.",
    mock: {
      folder: "All chats",
      chats: [
        { name: "Design team", snippet: "Mina: Updated the launch checklist", time: "09:41", unread: 3 },
        { name: "Sara Ahmadi", snippet: "See you at 14:00!", time: "09:12" },
        { name: "Product updates", snippet: "Release notes for this week", time: "Yesterday" },
      ],
      chatTitle: "Design team",
      online: "4 members · 2 online",
      messages: [
        { text: "The new three-panel layout is ready for review." },
        { own: true, text: "Looks great — did the mobile navigation land too?" },
        { text: "Yes, and Persian RTL is verified." },
      ],
      placeholder: "Write a message…",
      aiName: "AI assistant",
      aiHint: "Consent required before use",
    },
  },
  fa: {
    nav: { features: "ویژگی‌ها", security: "امنیت", ai: "دستیار هوشمند", signIn: "ورود" },
    badge: "پیام‌رسانی بلادرنگ خودمیزبان",
    h1: "پیام‌رسانی هم‌گام با تیم شما — با هوش مصنوعی تحت کنترل خودتان.",
    lead:
      "نوا گفتگوهای خصوصی، گروه‌ها، کانال‌ها، پوشه‌ها و رسانه‌ها را در کنار دستیار هوشمند مبتنی بر رضایت صریح گرد هم می‌آورد. یک پایگاه کد یکپارچه و قابل ممیزی با Node.js و Next.js که خودتان می‌توانید اجرا کنید.",
    ctaPrimary: "ورود به نوا",
    ctaSecondary: "دیدن امکانات",
    previewLabel: "پیش‌نمایش محصول",
    loginHeading: "خوش آمدید",
    loginSub: "برای ورود به فضای کاری نوا وارد شوید",
    featuresTitle: "هر آنچه یک پیام‌رسان مدرن نیاز دارد",
    featuresLead: "امکانات واقعی پیاده‌سازی‌شده در همین کدبیس — بدون ادعای اثبات‌نشده.",
    features: [
      { icon: MessageSquare, title: "گفتگوهای بلادرنگ", body: "گفتگوهای خصوصی، گروه‌ها و کانال‌های پخش با WebSocket، وضعیت تحویل و خوانده‌شدن." },
      { icon: Folder, title: "سازمان‌دهی دلخواه", body: "سنجاق کردن، بایگانی، پوشه‌بندی و جستجوی پیام‌ها و افراد." },
      { icon: Paperclip, title: "رسانه‌های غنی", body: "پیوست فایل با نمایش پیشرفت و امکان لغو، پیش‌نمایش تصویر با بزرگ‌نمایی و دانلود." },
      { icon: Users, title: "گروه‌ها و دعوت‌ها", body: "نقش‌های اعضا، لینک دعوت، حالت آهسته، سنجاق پیام و گزارش تخلف." },
      { icon: Languages, title: "انگلیسی و فارسی", body: "پشتیبانی کامل راست‌به‌چپ برای فارسی، همراه با پوسته روشن، تیره و سیستمی." },
      { icon: Palette, title: "ظاهر شخصی", body: "رنگ تأکیدی دلخواه، تراکم فشرده پیام‌ها و اندازه قلم قابل تنظیم، همگام با حساب شما." },
      { icon: SlidersHorizontal, title: "مرکز کنترل انیمیشن", body: "حالت‌های کامل، متعادل، حداقلی یا بدون انیمیشن — با کنترل مستقل برای پیام‌رسانی، ناوبری، رابط کاربری، تزئینی، رسانه و هوش مصنوعی." },
      { icon: KeyRound, title: "امنیت حساب", body: "ورود دو مرحله‌ای TOTP، مدیریت نشست‌ها، تأیید ایمیل و بازیابی رمز عبور." },
    ],
    motionTitle: "حرکتی که به شما احترام می‌گذارد",
    motionLead:
      "موتور انیمیشن متمرکز نوا خود را با دستگاه و ترجیحات شما تطبیق می‌دهد. یک حالت کلی انتخاب کنید، هر دسته را جداگانه تنظیم کنید و تغییرات فوراً بدون بارگذاری مجدد اعمال می‌شوند.",
    motionPoints: [
      "پیروی خودکار از تنظیم کاهش حرکت سیستم‌عامل",
      "کنترل مستقل برای انیمیشن‌های پیام‌رسانی، ناوبری، رابط کاربری، تزئینی، رسانه و هوش مصنوعی",
      "توقف جلوه‌های تزئینی در زبانه‌های پنهان بدون از بین بردن بازخوردهای کاربردی",
      "همگام‌سازی با حساب شما تا همه دستگاه‌ها تجربه‌ای یکسان داشته باشند",
    ],
    aiTitle: "دستیار هوشمندی که اول می‌پرسد",
    aiLead:
      "دستیار هوشمند مستقل از سرویس‌دهنده و اختیاری است. هرگز به‌جای شما پیامی نمی‌فرستد و هر ابزار در سرور مجوزسنجی می‌شود.",
    aiPoints: [
      "رضایت صریح پیش از ارسال محتوای پیام به سرویس‌دهنده هوش مصنوعی",
      "پاسخ‌های جریانی با امکان توقف و سقف روزانه توکن برای هر کاربر",
      "عملیات زمینه‌ای: بازنویسی، اصلاح گرامر، ترجمه، خلاصه‌سازی و پیشنهاد پاسخ",
      "هر نتیجه فقط پیش‌نمایش است — شما تصمیم می‌گیرید درج، جایگزینی یا کپی شود",
    ],
    securityTitle: "امنیت از پایه",
    securityLead: "مجوزسنجی سمت سرور، ثبت ممیزی و پیش‌فرض‌های دفاعی بخشی از طراحی هسته هستند.",
    securityPoints: [
      { icon: ShieldCheck, title: "بررسی‌های سمت سرور", body: "عضویت و نقش برای هر گفتگو، پیام و عملیات مدیریتی در سرور بررسی می‌شود." },
      { icon: KeyRound, title: "کنترل نشست", body: "با خروج یا تغییر رمز، نشست‌ها و اتصال‌های WebSocket هم‌زمان باطل می‌شوند." },
      { icon: Sparkles, title: "ابزارهای هوش مصنوعی ممیزی‌شده", body: "ابزارهای مجاز، ورودی محدود، طرح‌واره سخت‌گیرانه و ثبت ممیزی عملیات حساس." },
    ],
    honestyTitle: "شفاف درباره رمزنگاری",
    honestyBody:
      "نوا در صورت استقرار روی HTTPS ترافیک را در مسیر رمز می‌کند و رمز عبورها را با Argon2id نگه می‌دارد. این سرویس رمزنگاری سرتاسری نیست — امکانات سمت سرور مانند جستجو، هوش مصنوعی و مدیریت نیازمند دسترسی سرور به داده پیام‌هاست.",
    footer: "نوا — پیام‌رسان خودمیزبان با دستیار هوشمند مبتنی بر رضایت.",
    mock: {
      folder: "همه گفتگوها",
      chats: [
        { name: "تیم طراحی", snippet: "مینا: چک‌لیست انتشار به‌روز شد", time: "۰۹:۴۱", unread: 3 },
        { name: "سارا احمدی", snippet: "ساعت ۱۴ می‌بینمت!", time: "۰۹:۱۲" },
        { name: "اخبار محصول", snippet: "یادداشت انتشار این هفته", time: "دیروز" },
      ],
      chatTitle: "تیم طراحی",
      online: "۴ عضو · ۲ نفر آنلاین",
      messages: [
        { text: "چیدمان جدید سه‌بخشی آماده بررسی است." },
        { own: true, text: "عالی است — ناوبری موبایل هم اضافه شد؟" },
        { text: "بله، و راست‌به‌چپ فارسی هم بررسی شد." },
      ],
      placeholder: "پیام بنویسید…",
      aiName: "دستیار هوشمند",
      aiHint: "برای استفاده رضایت لازم است",
    },
  },
};

export function LandingPage() {
  const locale = useSessionStore((s) => s.locale);
  const theme = useSessionStore((s) => s.theme);
  const setLocale = useSessionStore((s) => s.setLocale);
  const setTheme = useSessionStore((s) => s.setTheme);
  const c = COPY[locale];
  const fa = locale === "fa";

  // Sync locale/theme from cookies on first paint (mirrors the auth screens).
  useEffect(() => {
    const l = document.cookie.match(/(?:^|; )nova_locale=(en|fa)/);
    if (l) setLocale(l[1] as "en" | "fa");
    const th = document.cookie.match(/(?:^|; )nova_theme=(light|dark|system)/);
    if (th) setTheme(th[1] as "light" | "dark" | "system");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function toggleLocale() {
    setLocale(fa ? "en" : "fa");
  }
  function toggleTheme() {
    const isDark =
      theme === "dark" ||
      (theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
    setTheme(isDark ? "light" : "dark");
    applyTheme(isDark ? "light" : "dark");
  }
  const isDarkNow =
    theme === "dark" ||
    (typeof window !== "undefined" &&
      theme === "system" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches);

  return (
    <div className="landing-shell relative min-h-dvh overflow-hidden text-main" dir={fa ? "rtl" : "ltr"}>
      {/* Decorative ambient layer — respects the decorative animation switch
          and pauses when the tab is hidden. Purely presentational. */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-0 overflow-hidden">
        <div className="motion-ambient motion-float absolute -top-28 end-[-5rem] h-72 w-72 rounded-full bg-accent/15 blur-3xl" />
        <div
          className="motion-ambient motion-float absolute top-[38rem] start-[-7rem] h-80 w-80 rounded-full bg-sky-500/10 blur-3xl"
          style={{ animationDelay: "1.4s" }}
        />
      </div>
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:start-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-accent focus:px-3 focus:py-2 focus:text-sm focus:text-white"
      >
        {fa ? "رفتن به محتوای اصلی" : "Skip to main content"}
      </a>

      <header className="relative z-10 mx-auto flex w-full max-w-6xl items-center justify-between gap-3 px-4 py-4 sm:px-6">
        <a href="#top" className="flex items-center gap-2.5 rounded-lg">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent text-base font-bold text-white shadow-sm">
            N
          </span>
          <span className="text-lg font-semibold tracking-tight">Nova</span>
        </a>
        <nav aria-label={fa ? "ناوبری صفحه اصلی" : "Landing navigation"} className="hidden items-center gap-1 sm:flex">
          <a href="#features" className="rounded-lg px-3 py-1.5 text-sm text-secondary hover:bg-tertiary hover:text-main">
            {c.nav.features}
          </a>
          <a href="#ai" className="rounded-lg px-3 py-1.5 text-sm text-secondary hover:bg-tertiary hover:text-main">
            {c.nav.ai}
          </a>
          <a href="#security" className="rounded-lg px-3 py-1.5 text-sm text-secondary hover:bg-tertiary hover:text-main">
            {c.nav.security}
          </a>
        </nav>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={toggleLocale}
            className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-secondary hover:bg-tertiary hover:text-main"
            aria-label={fa ? "Switch to English" : "تغییر زبان به فارسی"}
          >
            {fa ? "English" : "فارسی"}
          </button>
          <button
            type="button"
            onClick={toggleTheme}
            className="rounded-lg p-2 text-secondary hover:bg-tertiary hover:text-main"
            aria-label={fa ? "تغییر پوسته" : "Toggle theme"}
          >
            {isDarkNow ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
          <a
            href="#login"
            className="rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90"
          >
            {c.nav.signIn}
          </a>
        </div>
      </header>

      <main id="main-content" className="relative z-10">
        {/* Hero */}
        <section id="top" className="mx-auto grid w-full max-w-6xl items-center gap-10 px-4 pb-14 pt-6 sm:px-6 lg:grid-cols-[1.05fr_0.95fr] lg:pt-12">
          <div>
            <p
              className="motion-hero-reveal inline-flex items-center gap-2 rounded-full border border-app bg-secondary px-3 py-1 text-xs font-medium text-secondary"
              style={{ "--reveal-index": 0 } as React.CSSProperties}
            >
              <span className="motion-reaction-pop h-1.5 w-1.5 rounded-full bg-accent" />
              {c.badge}
            </p>
            <h1
              className="motion-hero-reveal mt-4 text-3xl font-semibold leading-tight tracking-tight text-main sm:text-4xl lg:text-[2.6rem]"
              style={{ "--reveal-index": 1 } as React.CSSProperties}
            >
              {c.h1}
            </h1>
            <p
              className="motion-hero-reveal mt-4 max-w-xl text-base leading-relaxed text-secondary"
              style={{ "--reveal-index": 2 } as React.CSSProperties}
            >
              {c.lead}
            </p>
            <div
              className="motion-hero-reveal mt-6 flex flex-wrap items-center gap-3"
              style={{ "--reveal-index": 3 } as React.CSSProperties}
            >
              <a
                href="#login"
                className="motion-gradient-move inline-flex items-center gap-2 rounded-xl bg-accent bg-gradient-to-r from-accent via-accent to-indigo-500 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-opacity hover:opacity-90"
              >
                {c.ctaPrimary}
                <ArrowRight className="h-4 w-4 rtl:rotate-180" />
              </a>
              <a
                href="#features"
                className="inline-flex items-center gap-2 rounded-xl border border-app bg-app px-4 py-2.5 text-sm font-medium text-main hover:bg-tertiary"
              >
                {c.ctaSecondary}
              </a>
            </div>
          </div>

          <div
            id="login"
            className="motion-hero-reveal scroll-mt-6"
            style={{ "--reveal-index": 2 } as React.CSSProperties}
          >
            <LoginScreen embedded />
            <p className="mt-3 text-center text-[11px] leading-relaxed text-secondary">
              {fa ? "رمزنگاری سرتاسری نیست؛ برای جزئیات بخش امنیت را ببینید." : "Not end-to-end encrypted — see the security section."}
            </p>
          </div>
        </section>

        {/* Product preview */}
        <section aria-label={c.previewLabel} className="mx-auto w-full max-w-6xl px-4 pb-16 sm:px-6">
          <p className="mb-3 text-center text-xs font-semibold uppercase tracking-wider text-secondary">
            {c.previewLabel}
          </p>
          <div className="surface-elevated motion-hero-reveal relative overflow-hidden rounded-2xl border border-app">
            <div
              aria-hidden="true"
              className="motion-shimmer absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-accent/70 to-transparent"
            />
            <div className="grid min-h-[320px] grid-cols-1 md:grid-cols-[150px_220px_1fr_190px]">
              {/* mock rail */}
              <div className="hidden flex-col items-center gap-3 border-e border-app bg-secondary/70 py-4 md:flex">
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent text-sm font-bold text-white">N</span>
                {[MessageSquare, Users, Megaphone, Bookmark, Sparkles].map((Icon, i) => (
                  <span
                    key={i}
                    className={cn(
                      "flex h-9 w-9 items-center justify-center rounded-xl",
                      i === 0 ? "bg-accent text-white" : "text-secondary"
                    )}
                  >
                    <Icon className="h-4 w-4" />
                  </span>
                ))}
              </div>
              {/* mock list */}
              <div className="hidden border-e border-app bg-app p-2.5 md:block">
                <div className="mb-2 flex items-center gap-1.5 rounded-full border border-app bg-secondary px-2.5 py-1.5 text-[11px] text-secondary">
                  <Search className="h-3 w-3" />
                  {c.mock.folder}
                </div>
                {c.mock.chats.map((chat, i) => (
                  <div
                    key={chat.name}
                    className={cn(
                      "mb-1 rounded-lg px-2 py-1.5",
                      i === 0 ? "bg-accent/10" : ""
                    )}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate text-xs font-medium text-main">{chat.name}</span>
                      {chat.unread ? (
                        <span className="rounded-full bg-accent px-1.5 text-[10px] font-semibold text-white">
                          {chat.unread}
                        </span>
                      ) : null}
                    </div>
                    <p className="truncate text-[10px] text-secondary">{chat.snippet}</p>
                  </div>
                ))}
              </div>
              {/* mock conversation */}
              <div className="flex min-w-0 flex-col border-e border-app">
                <div className="flex items-center gap-2 border-b border-app px-3 py-2.5">
                  <span className="flex h-8 w-8 items-center justify-center rounded-full bg-gradient-to-br from-sky-500 to-indigo-500 text-[11px] font-semibold text-white">
                    DT
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-xs font-semibold text-main">{c.mock.chatTitle}</p>
                    <p className="truncate text-[10px] text-secondary">{c.mock.online}</p>
                  </div>
                  <Pin className="ms-auto h-3.5 w-3.5 text-secondary" />
                </div>
                <div className="flex flex-1 flex-col justify-end gap-2 p-3">
                  {c.mock.messages.map((m, i) => (
                    <div key={i} className={cn("flex", m.own ? "justify-end" : "justify-start")}>
                      <div
                        className={cn(
                          "max-w-[85%] rounded-2xl px-3 py-1.5 text-[11px] leading-relaxed",
                          m.own ? "bg-bubble-out text-main" : "border border-app bg-bubble-in text-main"
                        )}
                      >
                        {m.text}
                        {m.own && (
                          <span className="ms-1.5 inline-flex align-middle text-accent">
                            <CheckCheck className="h-3 w-3" />
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
                <div className="flex items-center gap-2 border-t border-app p-2.5">
                  <Paperclip className="h-3.5 w-3.5 text-secondary" />
                  <span className="flex-1 rounded-full border border-app bg-secondary px-3 py-1.5 text-[10px] text-secondary">
                    {c.mock.placeholder}
                  </span>
                  <span className="flex h-7 w-7 items-center justify-center rounded-full bg-accent text-white">
                    <Send className="h-3 w-3 rtl:-scale-x-100" />
                  </span>
                </div>
              </div>
              {/* mock AI panel */}
              <div className="hidden flex-col gap-2 bg-secondary/50 p-2.5 md:flex">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-main">
                  <Sparkles className="h-3.5 w-3.5 text-accent" />
                  {c.mock.aiName}
                </div>
                <div className="rounded-xl border border-app bg-app p-2 text-[10px] leading-relaxed text-secondary">
                  {fa
                    ? "پاسخ‌ها فقط پس از رضایت صریح فعال می‌شوند. هیچ پیامی خودکار ارسال نمی‌شود."
                    : "AI replies are enabled only after explicit consent. Nothing is sent automatically."}
                </div>
                <div className="mt-auto flex items-center gap-1.5 rounded-xl border border-dashed border-app px-2 py-1.5 text-[10px] text-secondary">
                  <Bot className="h-3.5 w-3.5 text-accent" />
                  {c.mock.aiHint}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Animation Control Center showcase */}
        <section
          id="motion"
          aria-labelledby="motion-heading"
          className="mx-auto w-full max-w-6xl scroll-mt-6 px-4 pb-14 sm:px-6"
        >
          <div className="grid gap-8 rounded-2xl border border-app bg-secondary/40 p-6 sm:p-8 lg:grid-cols-[1.1fr_0.9fr]">
            <div>
              <p className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-accent">
                <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" /> {fa ? "کنترل حرکت" : "Motion control"}
              </p>
              <h2 id="motion-heading" className="mt-3 text-2xl font-semibold tracking-tight text-main">
                {c.motionTitle}
              </h2>
              <p className="mt-3 max-w-xl text-sm leading-relaxed text-secondary">{c.motionLead}</p>
              <ul className="mt-5 space-y-2.5">
                {c.motionPoints.map((point) => (
                  <li key={point} className="flex items-start gap-2.5 text-sm text-main">
                    <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent/10 text-accent">
                      <CheckCheck className="h-3 w-3" aria-hidden="true" />
                    </span>
                    {point}
                  </li>
                ))}
              </ul>
            </div>
            <div aria-hidden="true" className="rounded-2xl border border-app bg-app p-4 shadow-sm">
              <div className="flex items-center gap-2 text-xs font-semibold text-main">
                <Sparkles className="h-3.5 w-3.5 text-accent" />
                {fa ? "مرکز کنترل انیمیشن" : "Animation Control Center"}
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2">
                {(fa
                  ? ["حرکت کامل", "متعادل", "حداقلی", "بدون انیمیشن"]
                  : ["Full Motion", "Balanced", "Minimal", "No Animations"]
                ).map((label, index) => (
                  <div
                    key={label}
                    className={cn(
                      "rounded-xl border px-2.5 py-2 text-[11px] font-medium",
                      index === 1
                        ? "border-accent bg-accent/10 text-accent ring-1 ring-accent/30"
                        : "border-app bg-secondary/60 text-secondary"
                    )}
                  >
                    {label}
                  </div>
                ))}
              </div>
              <div className="mt-3 space-y-1.5">
                {(fa
                  ? ["پیام‌رسانی", "ناوبری", "رابط کاربری", "تزئینی", "رسانه", "هوش مصنوعی"]
                  : ["Messaging", "Navigation", "Interface", "Decorative", "Media", "AI"]
                ).map((label, index) => (
                  <div
                    key={label}
                    className="flex items-center justify-between rounded-lg bg-secondary/60 px-2.5 py-1.5 text-[11px] text-main"
                  >
                    {label}
                    <span
                      className={cn(
                        "h-4 w-7 rounded-full p-0.5",
                        index === 3 ? "bg-tertiary" : "bg-accent"
                      )}
                    >
                      <span
                        className={cn(
                          "block h-3 w-3 rounded-full bg-white transition-transform",
                          index === 3 ? "translate-x-0 rtl:-translate-x-0" : "translate-x-3 rtl:-translate-x-3"
                        )}
                      />
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* Features */}
        <section id="features" className="mx-auto w-full max-w-6xl scroll-mt-6 px-4 py-14 sm:px-6">
          <h2 className="text-2xl font-semibold tracking-tight text-main">{c.featuresTitle}</h2>
          <p className="mt-2 max-w-2xl text-sm text-secondary">{c.featuresLead}</p>
          <ul className="mt-7 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {c.features.map(({ icon: Icon, title, body }) => (
              <li key={title} className="rounded-2xl border border-app bg-app p-5 transition-transform hover:-translate-y-0.5">
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent/10 text-accent">
                  <Icon className="h-4 w-4" />
                </span>
                <h3 className="mt-3 text-sm font-semibold text-main">{title}</h3>
                <p className="mt-1 text-sm leading-relaxed text-secondary">{body}</p>
              </li>
            ))}
          </ul>
        </section>

        {/* AI */}
        <section id="ai" className="mx-auto w-full max-w-6xl scroll-mt-6 px-4 py-14 sm:px-6">
          <div className="grid gap-8 rounded-2xl border border-app bg-app p-6 sm:p-8 lg:grid-cols-2">
            <div>
              <p className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-accent">
                <Sparkles className="h-3.5 w-3.5" /> {c.nav.ai}
              </p>
              <h2 className="mt-3 text-2xl font-semibold tracking-tight text-main">{c.aiTitle}</h2>
              <p className="mt-3 text-sm leading-relaxed text-secondary">{c.aiLead}</p>
            </div>
            <ul className="space-y-3 self-center">
              {c.aiPoints.map((point) => (
                <li key={point} className="flex items-start gap-2.5 text-sm text-main">
                  <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent/10 text-accent">
                    <CheckCheck className="h-3 w-3" />
                  </span>
                  {point}
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* Security */}
        <section id="security" className="mx-auto w-full max-w-6xl scroll-mt-6 px-4 py-14 sm:px-6">
          <h2 className="text-2xl font-semibold tracking-tight text-main">{c.securityTitle}</h2>
          <p className="mt-2 max-w-2xl text-sm text-secondary">{c.securityLead}</p>
          <div className="mt-7 grid gap-4 md:grid-cols-3">
            {c.securityPoints.map(({ icon: Icon, title, body }) => (
              <div key={title} className="rounded-2xl border border-app bg-app p-5">
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent/10 text-accent">
                  <Icon className="h-4 w-4" />
                </span>
                <h3 className="mt-3 text-sm font-semibold text-main">{title}</h3>
                <p className="mt-1 text-sm leading-relaxed text-secondary">{body}</p>
              </div>
            ))}
          </div>
          <div className="mt-8 rounded-2xl border border-amber-500/30 bg-amber-500/5 p-5">
            <h3 className="text-sm font-semibold text-main">{c.honestyTitle}</h3>
            <p className="mt-1.5 text-sm leading-relaxed text-secondary">{c.honestyBody}</p>
          </div>
        </section>
      </main>

      <footer className="relative z-10 border-t border-app py-6">
        <p className="mx-auto max-w-6xl px-4 text-center text-xs text-secondary sm:px-6">{c.footer}</p>
      </footer>
    </div>
  );
}
