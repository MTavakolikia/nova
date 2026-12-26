/** Visual personalization shared by the settings UI, server validation and boot script. */
export const APPEARANCE_ACCENTS = ["indigo", "violet", "emerald", "rose", "amber", "sky"] as const;
export const APPEARANCE_DENSITIES = ["comfortable", "compact"] as const;
export const APPEARANCE_FONT_SIZES = ["small", "medium", "large"] as const;

export type AppearanceAccent = (typeof APPEARANCE_ACCENTS)[number];
export type AppearanceDensity = (typeof APPEARANCE_DENSITIES)[number];
export type AppearanceFontSize = (typeof APPEARANCE_FONT_SIZES)[number];

export interface AppearancePreferences {
  accent: AppearanceAccent;
  density: AppearanceDensity;
  fontSize: AppearanceFontSize;
}

export const APPEARANCE_STORAGE_KEY = "nova_appearance_v1";

export function defaultAppearancePreferences(): AppearancePreferences {
  return { accent: "indigo", density: "comfortable", fontSize: "medium" };
}

function includes<T extends string>(list: readonly T[], value: unknown): value is T {
  return typeof value === "string" && (list as readonly string[]).includes(value);
}

export function sanitizeAppearancePreferences(input: unknown): AppearancePreferences {
  const result = defaultAppearancePreferences();
  if (!input || typeof input !== "object" || Array.isArray(input)) return result;
  const raw = input as Record<string, unknown>;
  if (includes(APPEARANCE_ACCENTS, raw.accent)) result.accent = raw.accent;
  if (includes(APPEARANCE_DENSITIES, raw.density)) result.density = raw.density;
  if (includes(APPEARANCE_FONT_SIZES, raw.fontSize)) result.fontSize = raw.fontSize;
  return result;
}

export function readStoredAppearance(): AppearancePreferences | null {
  try {
    if (typeof window === "undefined") return null;
    const raw = window.localStorage.getItem(APPEARANCE_STORAGE_KEY);
    if (!raw) return null;
    return sanitizeAppearancePreferences(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function writeStoredAppearance(prefs: AppearancePreferences): void {
  try {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    /* storage unavailable; server persistence still applies */
  }
}

/** Apply data attributes consumed by CSS tokens in globals.css. */
export function applyAppearance(
  input: unknown,
  root: HTMLElement | null = typeof document !== "undefined" ? document.documentElement : null
): AppearancePreferences {
  const prefs = sanitizeAppearancePreferences(input);
  if (root) {
    root.setAttribute("data-accent", prefs.accent);
    root.setAttribute("data-density", prefs.density);
    root.setAttribute("data-font-size", prefs.fontSize);
  }
  return prefs;
}

export function buildAppearanceBootScript(): string {
  return `(function(){try{var p=null;try{p=JSON.parse(localStorage.getItem("${APPEARANCE_STORAGE_KEY}")||"null")}catch(e){}if(!p||typeof p!=="object")return;var d=document.documentElement;if(["indigo","violet","emerald","rose","amber","sky"].indexOf(p.accent)>=0)d.setAttribute("data-accent",p.accent);if(["comfortable","compact"].indexOf(p.density)>=0)d.setAttribute("data-density",p.density);if(["small","medium","large"].indexOf(p.fontSize)>=0)d.setAttribute("data-font-size",p.fontSize)}catch(e){}})();`;
}
