/**
 * Nova centralized motion configuration.
 *
 * Pure, framework-free logic used by the MotionProvider, the Animation
 * Control Center, server-side preference validation and unit tests.
 *
 * Resolution precedence (highest first):
 *   1. OS `prefers-reduced-motion: reduce` forces the effective mode to `none`.
 *   2. Global mode `none` disables every animation.
 *   3. Individual feature override (`on`/`off`).
 *   4. Category override (`on`/`off`).
 *   5. Category default for the effective global mode.
 */
export const MOTION_PREFERENCES_VERSION = 1 as const;
export const MOTION_STORAGE_KEY = "nova_motion_prefs_v1";

export const MOTION_MODES = ["full", "balanced", "minimal", "none", "system"] as const;
export type MotionMode = (typeof MOTION_MODES)[number];

export const MOTION_CATEGORIES = [
  "messaging",
  "navigation",
  "interface",
  "decorative",
  "media",
  "ai",
] as const;
export type MotionCategory = (typeof MOTION_CATEGORIES)[number];

/** Every controllable animation, grouped by category. Names are unique. */
export const MOTION_FEATURES = {
  messaging: [
    "messageAppear",
    "messageSend",
    "messageReceive",
    "messageEdit",
    "messageDelete",
    "messageReaction",
    "messageReply",
    "messageForward",
    "messageGrouping",
    "readReceipt",
    "typingIndicator",
    "unreadIndicator",
  ],
  navigation: [
    "pageTransition",
    "conversationSwitch",
    "sidebar",
    "modal",
    "drawer",
    "dropdown",
    "tabs",
    "contextMenu",
    "settingsNavigation",
  ],
  interface: [
    "buttonPress",
    "hoverEffects",
    "pressFeedback",
    "tooltip",
    "toast",
    "skeleton",
    "loading",
    "progress",
    "emptyState",
  ],
  decorative: [
    "animatedBackground",
    "particles",
    "gradientMovement",
    "borderBeam",
    "shimmer",
    "ambientEffects",
    "floatingElements",
    "animatedIllustrations",
  ],
  media: [
    "gifPlayback",
    "animatedStickers",
    "emojiEffects",
    "videoAutoplay",
    "videoPreviews",
    "imageGallery",
    "lightbox",
    "voiceWaveform",
  ],
  ai: [
    "aiStreaming",
    "aiTypingIndicator",
    "aiThinking",
    "aiContentAppear",
    "aiStreamingCursor",
    "aiToolStatus",
  ],
} as const satisfies Record<MotionCategory, readonly string[]>;

export type MotionFeature = {
  [C in MotionCategory]: (typeof MOTION_FEATURES)[C][number];
}[MotionCategory];

export type MotionOverride = "inherit" | "on" | "off";

export interface MotionPreferences {
  version: typeof MOTION_PREFERENCES_VERSION;
  mode: MotionMode;
  categories: Record<MotionCategory, MotionOverride>;
  /** Only explicitly overridden features are stored; missing means inherit. */
  features: Partial<Record<MotionFeature, MotionOverride>>;
}

export interface MotionPreferencesPatch {
  version?: typeof MOTION_PREFERENCES_VERSION;
  mode?: MotionMode;
  categories?: Partial<Record<MotionCategory, MotionOverride>>;
  features?: Partial<Record<MotionFeature, MotionOverride>>;
}

export interface MotionResolution {
  /** Mode actually applied after system reduced-motion resolution. */
  effectiveMode: Exclude<MotionMode, "system">;
  requestedMode: MotionMode;
  /** True when the OS reduced-motion setting is forcing animations off. */
  reducedMotion: boolean;
  /** True when the requested mode is `system` and no OS override is active. */
  followsSystem: boolean;
  /** Multiplier applied to base animation durations (0 for `none`). */
  durationScale: number;
  durations: {
    fast: number;
    base: number;
    slow: number;
  };
  categories: Record<MotionCategory, boolean>;
  features: Record<MotionFeature, boolean>;
}

const ALL_FEATURES = MOTION_CATEGORIES.flatMap((category) =>
  MOTION_FEATURES[category].map((feature) => feature as MotionFeature)
);

const BASE_DURATIONS = { fast: 120, base: 200, slow: 320 } as const;

/** Category defaults per concrete mode (`system` resolves to balanced/none). */
const MODE_CATEGORY_DEFAULTS: Record<
  Exclude<MotionMode, "system">,
  Record<MotionCategory, boolean>
> = {
  full: {
    messaging: true,
    navigation: true,
    interface: true,
    decorative: true,
    media: true,
    ai: true,
  },
  balanced: {
    messaging: true,
    navigation: true,
    interface: true,
    decorative: true,
    media: true,
    ai: true,
  },
  minimal: {
    messaging: true,
    navigation: true,
    interface: true,
    decorative: false,
    media: true,
    ai: true,
  },
  none: {
    messaging: false,
    navigation: false,
    interface: false,
    decorative: false,
    media: false,
    ai: false,
  },
};

const MODE_DURATION_SCALE: Record<Exclude<MotionMode, "system">, number> = {
  full: 1,
  balanced: 0.85,
  minimal: 0.5,
  none: 0,
};

export function defaultMotionPreferences(): MotionPreferences {
  return {
    version: MOTION_PREFERENCES_VERSION,
    mode: "balanced",
    categories: {
      messaging: "inherit",
      navigation: "inherit",
      interface: "inherit",
      decorative: "inherit",
      media: "inherit",
      ai: "inherit",
    },
    features: {},
  };
}

/** True when the preferences differ from the defaults. */
export function isDefaultMotionPreferences(prefs: MotionPreferences): boolean {
  if (prefs.mode !== "balanced") return false;
  if (Object.values(prefs.categories).some((value) => value !== "inherit")) return false;
  return Object.keys(prefs.features).length === 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMotionMode(value: unknown): value is MotionMode {
  return typeof value === "string" && (MOTION_MODES as readonly string[]).includes(value);
}

function isOverride(value: unknown): value is MotionOverride {
  return value === "inherit" || value === "on" || value === "off";
}

function isFeature(value: string): value is MotionFeature {
  return (ALL_FEATURES as readonly string[]).includes(value);
}

/**
 * Defensive parser for localStorage / server JSON. Unknown keys and invalid
 * values are dropped; valid fields are preserved. Never throws.
 */
export function sanitizeMotionPreferences(input: unknown): MotionPreferences {
  let raw = input;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return defaultMotionPreferences();
    }
  }
  const prefs = defaultMotionPreferences();
  if (!isRecord(raw)) return prefs;

  if (isMotionMode(raw.mode)) prefs.mode = raw.mode;

  if (isRecord(raw.categories)) {
    for (const category of MOTION_CATEGORIES) {
      const value = raw.categories[category];
      if (isOverride(value)) prefs.categories[category] = value;
    }
  }

  if (isRecord(raw.features)) {
    for (const [key, value] of Object.entries(raw.features)) {
      if (isFeature(key) && (value === "on" || value === "off")) {
        prefs.features[key] = value;
      }
    }
  }
  return prefs;
}

/** Merge a partial update into existing preferences and sanitize the result. */
export function mergeMotionPreferences(
  base: MotionPreferences,
  patch: MotionPreferencesPatch | MotionPreferences | undefined | null
): MotionPreferences {
  const next: MotionPreferences = {
    version: MOTION_PREFERENCES_VERSION,
    mode: base.mode,
    categories: { ...base.categories },
    features: { ...base.features },
  };
  if (!patch) return next;

  if (isMotionMode(patch.mode)) next.mode = patch.mode;

  if (isRecord(patch.categories)) {
    for (const category of MOTION_CATEGORIES) {
      const value = (patch.categories as Record<string, unknown>)[category];
      if (isOverride(value)) next.categories[category] = value;
    }
  }

  if (isRecord(patch.features)) {
    for (const [key, value] of Object.entries(patch.features)) {
      if (!isFeature(key)) continue;
      if (value === "on" || value === "off") next.features[key] = value;
      else if (value === "inherit") delete next.features[key];
    }
  }
  return sanitizeMotionPreferences(next);
}

/**
 * Resolve effective animation switches for a given OS reduced-motion state.
 */
export function resolveMotionPreferences(
  prefs: MotionPreferences,
  opts: { reducedMotion?: boolean } = {}
): MotionResolution {
  const reducedMotion = opts.reducedMotion === true;
  const requestedMode = prefs.mode;
  const effectiveMode: Exclude<MotionMode, "system"> = reducedMotion
    ? "none"
    : requestedMode === "system"
      ? "balanced"
      : requestedMode;
  const followsSystem = requestedMode === "system" && !reducedMotion;
  const durationScale = MODE_DURATION_SCALE[effectiveMode];
  const defaults = MODE_CATEGORY_DEFAULTS[effectiveMode];

  const categories = {} as Record<MotionCategory, boolean>;
  for (const category of MOTION_CATEGORIES) {
    if (effectiveMode === "none") {
      categories[category] = false;
      continue;
    }
    const override = prefs.categories[category];
    categories[category] = override === "off" ? false : override === "on" ? true : defaults[category];
  }

  const features = {} as Record<MotionFeature, boolean>;
  for (const category of MOTION_CATEGORIES) {
    for (const feature of MOTION_FEATURES[category]) {
      const override = prefs.features[feature];
      if (effectiveMode === "none") {
        features[feature] = false;
      } else if (override === "off") {
        features[feature] = false;
      } else if (override === "on") {
        features[feature] = true;
      } else {
        features[feature] = categories[category];
      }
    }
  }

  return {
    effectiveMode,
    requestedMode,
    reducedMotion,
    followsSystem,
    durationScale,
    durations: {
      fast: Math.round(BASE_DURATIONS.fast * durationScale),
      base: Math.round(BASE_DURATIONS.base * durationScale),
      slow: Math.round(BASE_DURATIONS.slow * durationScale),
    },
    categories,
    features,
  };
}

/** DOM attributes applied to <html> so CSS and feature hooks stay in sync. */
export function motionDocumentAttributes(resolution: MotionResolution): Record<string, string> {
  const attrs: Record<string, string> = {
    "data-motion-mode": resolution.effectiveMode,
    "data-motion-requested": resolution.requestedMode,
    "data-motion-reduced": resolution.reducedMotion ? "true" : "false",
    "data-motion-enabled": resolution.effectiveMode === "none" ? "false" : "true",
  };
  for (const category of MOTION_CATEGORIES) {
    attrs[`data-motion-${category}`] = resolution.categories[category] ? "on" : "off";
  }
  return attrs;
}

/** CSS custom properties applied alongside the DOM attributes. */
export function motionCssVariables(resolution: MotionResolution): Record<string, string> {
  return {
    "--motion-fast": `${resolution.durations.fast}ms`,
    "--motion-base": `${resolution.durations.base}ms`,
    "--motion-slow": `${resolution.durations.slow}ms`,
  };
}

/** Feature labels for the Animation Control Center (English fallback). */
export function humanizeMotionKey(key: string): string {
  const special: Record<string, string> = {
    // messaging
    messageAppear: "New message appearance",
    messageSend: "Message sending",
    messageReceive: "Message receiving",
    messageEdit: "Message editing",
    messageDelete: "Message deletion",
    messageReaction: "Message reactions",
    messageReply: "Reply transitions",
    messageForward: "Forward transitions",
    messageGrouping: "Message grouping",
    readReceipt: "Read receipt transitions",
    typingIndicator: "Typing indicators",
    unreadIndicator: "New unread message indicators",
    // navigation
    pageTransition: "Page transitions",
    conversationSwitch: "Conversation switching",
    sidebar: "Sidebar opening and closing",
    modal: "Modal transitions",
    drawer: "Drawer transitions",
    dropdown: "Dropdown menus",
    tabs: "Tabs",
    contextMenu: "Context menus",
    settingsNavigation: "Settings navigation",
    // interface
    buttonPress: "Button interactions",
    hoverEffects: "Hover effects",
    pressFeedback: "Press feedback",
    tooltip: "Tooltips",
    toast: "Toast notifications",
    skeleton: "Skeleton transitions",
    loading: "Loading indicators",
    progress: "Progress indicators",
    emptyState: "Empty states",
    // decorative
    animatedBackground: "Animated backgrounds",
    particles: "Particles",
    gradientMovement: "Gradient movement",
    borderBeam: "Border beam",
    shimmer: "Shimmer",
    ambientEffects: "Ambient effects",
    floatingElements: "Floating elements",
    animatedIllustrations: "Animated illustrations",
    // media
    gifPlayback: "GIF playback",
    animatedStickers: "Animated stickers",
    emojiEffects: "Emoji effects",
    videoAutoplay: "Video autoplay",
    videoPreviews: "Video previews",
    imageGallery: "Image gallery transitions",
    lightbox: "Lightbox transitions",
    voiceWaveform: "Voice waveform animations",
    // AI
    aiStreaming: "AI response streaming",
    aiTypingIndicator: "AI typing indicator",
    aiThinking: "AI thinking indicator",
    aiContentAppear: "AI content appearance",
    aiStreamingCursor: "AI streaming cursor",
    aiToolStatus: "AI tool status transitions",
  };
  if (special[key]) return special[key];
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/^./, (c) => c.toUpperCase());
}

/**
 * Inline boot script for <head>: applies saved motion preferences before the
 * first paint so animation opt-outs do not flash. Mirrors the resolution rules
 * in `resolveMotionPreferences`; the provider takes over after hydration.
 */
export function buildMotionBootScript(): string {
  const config = JSON.stringify({
    key: MOTION_STORAGE_KEY,
    modes: MOTION_MODES,
    categories: MOTION_CATEGORIES,
    defaults: MODE_CATEGORY_DEFAULTS,
    scales: MODE_DURATION_SCALE,
  });
  return `(function(){try{var C=${config};var raw=null;try{raw=localStorage.getItem(C.key)}catch(e){}var p={};try{p=raw?JSON.parse(raw):{}}catch(e){}var m=C.modes.indexOf(p.mode)>=0?p.mode:"balanced";var r=window.matchMedia?window.matchMedia("(prefers-reduced-motion: reduce)").matches:false;var e=r?"none":(m==="system"?"balanced":m);var d=document.documentElement;d.setAttribute("data-motion-mode",e);d.setAttribute("data-motion-requested",m);d.setAttribute("data-motion-reduced",r?"true":"false");d.setAttribute("data-motion-enabled",e==="none"?"false":"true");var sc=C.scales[e];d.style.setProperty("--motion-fast",Math.round(120*sc)+"ms");d.style.setProperty("--motion-base",Math.round(200*sc)+"ms");d.style.setProperty("--motion-slow",Math.round(320*sc)+"ms");C.categories.forEach(function(c){var o=(p.categories&&p.categories[c])||"inherit";var on=e==="none"?false:o==="off"?false:o==="on"?true:!!C.defaults[e][c];d.setAttribute("data-motion-"+c,on?"on":"off")})}catch(e){}})();`;
}
