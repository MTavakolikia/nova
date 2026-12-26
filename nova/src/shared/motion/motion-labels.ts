import type { Locale } from "@/lib/i18n";
import type { MotionCategory, MotionMode, MotionOverride } from "./motion-config";

type LabelPair = { en: string; fa: string };

export const MOTION_COPY: Record<string, LabelPair> = {
  animations: { en: "Animations", fa: "انیمیشن‌ها" },
  animationsLead: {
    en: "Control motion across the whole app. Changes apply immediately and sync to your account.",
    fa: "حرکت را در سراسر برنامه کنترل کنید. تغییرات فوراً اعمال و با حساب شما همگام می‌شوند.",
  },
  motionMode: { en: "Global animation mode", fa: "حالت کلی انیمیشن" },
  motionCategories: { en: "Animation categories", fa: "دسته‌های انیمیشن" },
  motionCategoryHint: {
    en: "Each category can inherit the global mode or override it.",
    fa: "هر دسته می‌تواند از حالت کلی پیروی کند یا آن را بازنویسی کند.",
  },
  motionFeatures: { en: "Individual animations", fa: "انیمیشن‌های جداگانه" },
  motionFeaturesHint: {
    en: "Turn a single animation on or off. Overrides stay until you reset them.",
    fa: "یک انیمیشن را روشن یا خاموش کنید. بازنویسی‌ها تا زمان بازنشانی باقی می‌مانند.",
  },
  resetMotion: { en: "Reset to defaults", fa: "بازنشانی به پیش‌فرض‌ها" },
  motionInherit: { en: "Inherit", fa: "پیروی" },
  motionOn: { en: "On", fa: "روشن" },
  motionOff: { en: "Off", fa: "خاموش" },
  motionAuto: { en: "Auto", fa: "خودکار" },
  motionSaved: { en: "Animation settings saved", fa: "تنظیمات انیمیشن ذخیره شد" },
  motionReducedNotice: {
    en: "Your system requests reduced motion, so animations are disabled regardless of this setting.",
    fa: "سیستم شما کاهش حرکت را درخواست کرده است، بنابراین انیمیشن‌ها بدون توجه به این تنظیم غیرفعال هستند.",
  },
  motionSyncing: { en: "Syncing…", fa: "در حال همگام‌سازی…" },
  motionSyncFailed: {
    en: "Saved on this device; server sync failed.",
    fa: "روی این دستگاه ذخیره شد؛ همگام‌سازی با سرور ناموفق بود.",
  },
  previewMotion: { en: "Preview motion", fa: "پیش‌نمایش حرکت" },
};

export const MOTION_MODE_LABELS: Record<MotionMode, LabelPair> = {
  full: { en: "Full Motion", fa: "حرکت کامل" },
  balanced: { en: "Balanced Motion", fa: "حرکت متعادل" },
  minimal: { en: "Minimal Motion", fa: "حرکت حداقلی" },
  none: { en: "No Animations", fa: "بدون انیمیشن" },
  system: { en: "Follow System Preferences", fa: "پیروی از تنظیمات سیستم" },
};

export const MOTION_MODE_DESCRIPTIONS: Record<MotionMode, LabelPair> = {
  full: {
    en: "All functional and decorative motion at full duration.",
    fa: "همه حرکت‌های کاربردی و تزئینی با مدت کامل.",
  },
  balanced: {
    en: "The recommended default — smooth and crisp, slightly faster.",
    fa: "پیش‌فرض پیشنهادی — روان و سریع، کمی کوتاه‌تر.",
  },
  minimal: {
    en: "Short, essential feedback only; decorative motion stays off.",
    fa: "فقط بازخوردهای ضروری و کوتاه؛ حرکت تزئینی خاموش می‌ماند.",
  },
  none: {
    en: "No animations or transitions. All controls remain fully usable.",
    fa: "بدون انیمیشن یا انتقال. همه کنترل‌ها کاملاً قابل استفاده می‌مانند.",
  },
  system: {
    en: "Use Balanced Motion unless your system requests reduced motion.",
    fa: "استفاده از حرکت متعادل، مگر اینکه سیستم شما کاهش حرکت را درخواست کند.",
  },
};

export const MOTION_CATEGORY_LABELS: Record<MotionCategory, LabelPair> = {
  messaging: { en: "Messaging", fa: "پیام‌رسانی" },
  navigation: { en: "Navigation", fa: "ناوبری" },
  interface: { en: "Interface", fa: "رابط کاربری" },
  decorative: { en: "Decorative", fa: "تزئینی" },
  media: { en: "Media", fa: "رسانه" },
  ai: { en: "AI", fa: "هوش مصنوعی" },
};

export const MOTION_CATEGORY_DESCRIPTIONS: Record<MotionCategory, LabelPair> = {
  messaging: {
    en: "Messages, reactions, replies, read receipts and typing indicators.",
    fa: "پیام‌ها، واکنش‌ها، پاسخ‌ها، خوانده‌شدن و نشانگر تایپ.",
  },
  navigation: {
    en: "Panels, modals, menus, tabs and conversation switching.",
    fa: "پنل‌ها، پنجره‌ها، منوها، زبانه‌ها و جابه‌جایی گفتگو.",
  },
  interface: {
    en: "Buttons, hover feedback, toasts, progress and loading states.",
    fa: "دکمه‌ها، بازخورد اشاره، اعلان‌ها، پیشرفت و وضعیت بارگذاری.",
  },
  decorative: {
    en: "Ambient backgrounds, shimmer, particles and illustrations.",
    fa: "پس‌زمینه‌های محیطی، درخشش، ذرات و تصویرسازی‌ها.",
  },
  media: {
    en: "GIFs, stickers, galleries, lightboxes and media previews.",
    fa: "گیف‌ها، استیکرها، گالری‌ها، نمایشگر تصویر و پیش‌نمایش رسانه.",
  },
  ai: {
    en: "AI streaming, cursors, thinking indicators and tool status.",
    fa: "پخش زنده هوش مصنوعی، نشانگر تایپ، وضعیت تفکر و ابزارها.",
  },
};

export const MOTION_OVERRIDE_LABELS: Record<MotionOverride, LabelPair> = {
  inherit: MOTION_COPY.motionInherit!,
  on: MOTION_COPY.motionOn!,
  off: MOTION_COPY.motionOff!,
};

export function labelOf(pair: LabelPair, locale: Locale): string {
  return locale === "fa" ? pair.fa : pair.en;
}

export function motionCopy(key: keyof typeof MOTION_COPY, locale: Locale): string {
  return labelOf(MOTION_COPY[key]!, locale);
}

/** Persian feature labels for the Animation Control Center. */
export const MOTION_FEATURE_LABELS_FA: Record<string, string> = {
  messageAppear: "نمایش پیام جدید",
  messageSend: "ارسال پیام",
  messageReceive: "دریافت پیام",
  messageEdit: "ویرایش پیام",
  messageDelete: "حذف پیام",
  messageReaction: "واکنش‌های پیام",
  messageReply: "انتقال پاسخ",
  messageForward: "انتقال فوروارد",
  messageGrouping: "گروه‌بندی پیام‌ها",
  readReceipt: "انتقال خوانده‌شدن",
  typingIndicator: "نشانگر تایپ",
  unreadIndicator: "نشانگر پیام خوانده‌نشده",
  pageTransition: "انتقال بین صفحه‌ها",
  conversationSwitch: "جابه‌جایی گفتگو",
  sidebar: "باز و بسته شدن نوار کناری",
  modal: "انتقال پنجره‌ها",
  drawer: "انتقال کشوها",
  dropdown: "منوهای کشویی",
  tabs: "زبانه‌ها",
  contextMenu: "منوی زمینه",
  settingsNavigation: "ناوبری تنظیمات",
  buttonPress: "تعامل دکمه‌ها",
  hoverEffects: "جلوه‌های اشاره",
  pressFeedback: "بازخورد فشردن",
  tooltip: "راهنمای ابزار",
  toast: "اعلان‌های شناور",
  skeleton: "انتقال اسکلت بارگذاری",
  loading: "نشانگرهای بارگذاری",
  progress: "نشانگرهای پیشرفت",
  emptyState: "حالت‌های خالی",
  animatedBackground: "پس‌زمینه‌های متحرک",
  particles: "ذرات",
  gradientMovement: "حرکت گرادیان",
  borderBeam: "پرتو حاشیه",
  shimmer: "درخشش",
  ambientEffects: "جلوه‌های محیطی",
  floatingElements: "عناصر شناور",
  animatedIllustrations: "تصویرسازی‌های متحرک",
  gifPlayback: "پخش GIF",
  animatedStickers: "استیکرهای متحرک",
  emojiEffects: "جلوه‌های ایموجی",
  videoAutoplay: "پخش خودکار ویدیو",
  videoPreviews: "پیش‌نمایش ویدیو",
  imageGallery: "انتقال گالری تصاویر",
  lightbox: "انتقال نمایشگر تصویر",
  voiceWaveform: "انیمیشن موج صدا",
  aiStreaming: "پخش زنده پاسخ هوش مصنوعی",
  aiTypingIndicator: "نشانگر تایپ هوش مصنوعی",
  aiThinking: "نشانگر تفکر هوش مصنوعی",
  aiContentAppear: "نمایش محتوای هوش مصنوعی",
  aiStreamingCursor: "نشانگر پخش زنده هوش مصنوعی",
  aiToolStatus: "وضعیت ابزارهای هوش مصنوعی",
};

export function motionFeatureLabel(feature: string, locale: Locale, fallback: string): string {
  if (locale === "fa") return MOTION_FEATURE_LABELS_FA[feature] ?? fallback;
  return fallback;
}
