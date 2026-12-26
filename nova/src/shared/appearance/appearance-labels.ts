import type { AppearanceAccent, AppearanceDensity, AppearanceFontSize } from "./appearance";

type Pair = { en: string; fa: string };

export const APPEARANCE_COPY: Record<string, Pair> = {
  accent: { en: "Accent color", fa: "رنگ تأکیدی" },
  accentHint: { en: "Choose the color used for actions, highlights and outgoing bubbles.", fa: "رنگ اکشن‌ها، برجسته‌سازی‌ها و حباب‌های ارسالی را انتخاب کنید." },
  density: { en: "Message density", fa: "تراکم پیام‌ها" },
  densityHint: { en: "Compact mode fits more messages on screen.", fa: "حالت فشرده پیام‌های بیشتری را در صفحه نمایش می‌دهد." },
  fontSize: { en: "Font size", fa: "اندازه قلم" },
  fontSizeHint: { en: "Scales the whole interface for comfortable reading.", fa: "کل رابط کاربری را برای خوانایی بهتر مقیاس‌بندی می‌کند." },
  comfortable: { en: "Comfortable", fa: "راحت" },
  compact: { en: "Compact", fa: "فشرده" },
  small: { en: "Small", fa: "کوچک" },
  medium: { en: "Medium", fa: "متوسط" },
  large: { en: "Large", fa: "بزرگ" },
  resetAppearance: { en: "Reset appearance", fa: "بازنشانی ظاهر" },
  appearanceSaved: { en: "Appearance saved", fa: "ظاهر ذخیره شد" },
  appearanceSyncFailed: { en: "Saved on this device; server sync failed.", fa: "روی این دستگاه ذخیره شد؛ همگام‌سازی با سرور ناموفق بود." },
  appearanceSyncing: { en: "Syncing…", fa: "در حال همگام‌سازی…" },
  accentIndigo: { en: "Indigo", fa: "نیلی" },
  accentViolet: { en: "Violet", fa: "بنفش" },
  accentEmerald: { en: "Emerald", fa: "زمردی" },
  accentRose: { en: "Rose", fa: "سرخابی" },
  accentAmber: { en: "Amber", fa: "کهربایی" },
  accentSky: { en: "Sky", fa: "آسمانی" },
};

export const APPEARANCE_ACCENT_LABELS: Record<AppearanceAccent, Pair> = {
  indigo: APPEARANCE_COPY.accentIndigo!,
  violet: APPEARANCE_COPY.accentViolet!,
  emerald: APPEARANCE_COPY.accentEmerald!,
  rose: APPEARANCE_COPY.accentRose!,
  amber: APPEARANCE_COPY.accentAmber!,
  sky: APPEARANCE_COPY.accentSky!,
};

export const APPEARANCE_DENSITY_LABELS: Record<AppearanceDensity, Pair> = {
  comfortable: APPEARANCE_COPY.comfortable!,
  compact: APPEARANCE_COPY.compact!,
};

export const APPEARANCE_FONT_SIZE_LABELS: Record<AppearanceFontSize, Pair> = {
  small: APPEARANCE_COPY.small!,
  medium: APPEARANCE_COPY.medium!,
  large: APPEARANCE_COPY.large!,
};

export function appearanceCopy(key: keyof typeof APPEARANCE_COPY, locale: "en" | "fa"): string {
  const pair = APPEARANCE_COPY[key]!;
  return locale === "fa" ? pair.fa : pair.en;
}

export function appearanceLabel(pair: Pair, locale: "en" | "fa"): string {
  return locale === "fa" ? pair.fa : pair.en;
}
