import { describe, expect, it } from "vitest";
import {
  MOTION_CATEGORIES,
  MOTION_FEATURES,
  MOTION_STORAGE_KEY,
  buildMotionBootScript,
  defaultMotionPreferences,
  humanizeMotionKey,
  isDefaultMotionPreferences,
  mergeMotionPreferences,
  motionCssVariables,
  motionDocumentAttributes,
  resolveMotionPreferences,
  sanitizeMotionPreferences,
  type MotionFeature,
} from "@/shared/motion/motion-config";
import {
  patchStoredMotionPreferences,
  readStoredMotionPreferences,
  writeStoredMotionPreferences,
} from "@/shared/motion/motion-preferences";
import { MOTION_FEATURE_LABELS_FA, motionFeatureLabel } from "@/shared/motion/motion-labels";

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
    dump: () => Object.fromEntries(data.entries()),
  };
}

describe("motion configuration", () => {
  it("defaults to balanced with every category inheriting", () => {
    const prefs = defaultMotionPreferences();
    expect(prefs.mode).toBe("balanced");
    expect(isDefaultMotionPreferences(prefs)).toBe(true);
    expect(Object.values(prefs.categories).every((value) => value === "inherit")).toBe(true);
    expect(prefs.features).toEqual({});
  });

  it("feature registry is non-empty and unique across categories", () => {
    const all = MOTION_CATEGORIES.flatMap((category) => [...MOTION_FEATURES[category]]);
    expect(new Set(all).size).toBe(all.length);
    expect(all.length).toBeGreaterThan(40);
    for (const category of MOTION_CATEGORIES) {
      expect(MOTION_FEATURES[category].length).toBeGreaterThan(0);
    }
  });

  it("full mode enables every category and uses full durations", () => {
    const resolution = resolveMotionPreferences({ ...defaultMotionPreferences(), mode: "full" });
    expect(resolution.effectiveMode).toBe("full");
    expect(resolution.categories.decorative).toBe(true);
    expect(resolution.durations).toEqual({ fast: 120, base: 200, slow: 320 });
    expect(Object.values(resolution.features).every(Boolean)).toBe(true);
  });

  it("balanced mode uses a slightly faster scale than full", () => {
    const full = resolveMotionPreferences({ ...defaultMotionPreferences(), mode: "full" });
    const balanced = resolveMotionPreferences(defaultMotionPreferences());
    expect(balanced.effectiveMode).toBe("balanced");
    expect(balanced.durationScale).toBeLessThan(full.durationScale);
    expect(balanced.categories.decorative).toBe(true);
    expect(balanced.durations.base).toBeLessThan(full.durations.base);
  });

  it("minimal mode disables decorative motion but keeps functional categories", () => {
    const resolution = resolveMotionPreferences({ ...defaultMotionPreferences(), mode: "minimal" });
    expect(resolution.categories.decorative).toBe(false);
    expect(resolution.categories.messaging).toBe(true);
    expect(resolution.categories.navigation).toBe(true);
    expect(resolution.categories.interface).toBe(true);
    expect(resolution.categories.media).toBe(true);
    expect(resolution.categories.ai).toBe(true);
    expect(resolution.features.particles).toBe(false);
    expect(resolution.features.messageAppear).toBe(true);
  });

  it("none mode disables every category and all features", () => {
    const resolution = resolveMotionPreferences({ ...defaultMotionPreferences(), mode: "none" });
    expect(resolution.effectiveMode).toBe("none");
    expect(resolution.durations).toEqual({ fast: 0, base: 0, slow: 0 });
    expect(Object.values(resolution.categories).every((value) => value === false)).toBe(true);
    expect(Object.values(resolution.features).every((value) => value === false)).toBe(true);
  });

  it("system mode follows balanced unless OS requests reduced motion", () => {
    const prefs = { ...defaultMotionPreferences(), mode: "system" as const };
    const normal = resolveMotionPreferences(prefs, { reducedMotion: false });
    expect(normal.effectiveMode).toBe("balanced");
    expect(normal.followsSystem).toBe(true);
    const reduced = resolveMotionPreferences(prefs, { reducedMotion: true });
    expect(reduced.effectiveMode).toBe("none");
    expect(reduced.reducedMotion).toBe(true);
    expect(reduced.followsSystem).toBe(false);
  });

  it("OS reduced motion overrides every global mode and category override", () => {
    const prefs = mergeMotionPreferences(
      { ...defaultMotionPreferences(), mode: "full" },
      { categories: { decorative: "on" }, features: { particles: "on" } }
    );
    const resolution = resolveMotionPreferences(prefs, { reducedMotion: true });
    expect(resolution.effectiveMode).toBe("none");
    expect(resolution.categories.decorative).toBe(false);
    expect(resolution.features.particles).toBe(false);
    expect(resolution.durationScale).toBe(0);
  });

  it("category override enables or disables a category independently", () => {
    const base = { ...defaultMotionPreferences(), mode: "minimal" as const };
    const enabled = resolveMotionPreferences(mergeMotionPreferences(base, { categories: { decorative: "on" } }));
    expect(enabled.categories.decorative).toBe(true);
    expect(enabled.features.particles).toBe(true);
    const disabled = resolveMotionPreferences(mergeMotionPreferences({ ...base, mode: "full" }, { categories: { messaging: "off" } }));
    expect(disabled.categories.messaging).toBe(false);
    expect(disabled.features.messageAppear).toBe(false);
    expect(disabled.features.messageReaction).toBe(false);
  });

  it("feature override wins over its category and inherit removes it", () => {
    const prefs = mergeMotionPreferences(defaultMotionPreferences(), {
      features: { particles: "off", messageAppear: "off" },
    });
    const resolution = resolveMotionPreferences(prefs);
    expect(resolution.features.particles).toBe(false);
    expect(resolution.features.ambientEffects).toBe(true);
    expect(resolution.features.messageAppear).toBe(false);
    expect(resolution.features.messageSend).toBe(true);
    const cleared = mergeMotionPreferences(prefs, { features: { particles: "inherit" } });
    expect(cleared.features.particles).toBeUndefined();
  });

  it("sanitizes unknown keys, invalid modes and invalid overrides", () => {
    const sanitized = sanitizeMotionPreferences({
      mode: "turbo",
      categories: { messaging: "off", unknown: "on", decorative: "maybe" },
      features: { messageAppear: "off", notAFeature: "off", particles: "inherit" },
    });
    expect(sanitized.mode).toBe("balanced");
    expect(sanitized.categories.messaging).toBe("off");
    expect(sanitized.categories.decorative).toBe("inherit");
    expect(sanitized.features).toEqual({ messageAppear: "off" });
    expect(sanitizeMotionPreferences("not json")).toEqual(defaultMotionPreferences());
    expect(sanitizeMotionPreferences(null)).toEqual(defaultMotionPreferences());
  });

  it("sanitizes valid persisted JSON strings", () => {
    const parsed = sanitizeMotionPreferences(JSON.stringify({ mode: "minimal" }));
    expect(parsed.mode).toBe("minimal");
    expect(parsed.categories.messaging).toBe("inherit");
  });

  it("maps resolution to DOM attributes and CSS variables", () => {
    const resolution = resolveMotionPreferences({
      ...defaultMotionPreferences(),
      mode: "minimal",
    });
    const attrs = motionDocumentAttributes(resolution);
    expect(attrs["data-motion-mode"]).toBe("minimal");
    expect(attrs["data-motion-enabled"]).toBe("true");
    expect(attrs["data-motion-decorative"]).toBe("off");
    expect(attrs["data-motion-messaging"]).toBe("on");

    const none = resolveMotionPreferences({ ...defaultMotionPreferences(), mode: "none" });
    expect(motionDocumentAttributes(none)["data-motion-enabled"]).toBe("false");
    expect(motionCssVariables(none)).toEqual({
      "--motion-fast": "0ms",
      "--motion-base": "0ms",
      "--motion-slow": "0ms",
    });
    expect(motionCssVariables(resolution)["--motion-base"]).toBe("100ms");
  });

  it("produces a boot script that reads the same storage key and modes", () => {
    const script = buildMotionBootScript();
    expect(script).toContain(MOTION_STORAGE_KEY);
    expect(script).toContain("prefers-reduced-motion");
    expect(script).toContain("data-motion-mode");
    expect(script).toContain("data-motion-enabled");
    expect(script).toContain("--motion-base");
  });

  it("humanizes feature keys and provides Persian labels for every feature", () => {
    expect(humanizeMotionKey("messageAppear")).toBe("New message appearance");
    expect(humanizeMotionKey("particles")).toBe("Particles");
    for (const category of MOTION_CATEGORIES) {
      for (const feature of MOTION_FEATURES[category] as readonly MotionFeature[]) {
        const fa = MOTION_FEATURE_LABELS_FA[feature];
        expect(fa, `fa label for ${feature}`).toBeTruthy();
        expect(motionFeatureLabel(feature, "fa", "fallback")).toBe(fa);
        expect(motionFeatureLabel(feature, "en", "Fallback")).toBe("Fallback");
      }
    }
  });
});

describe("motion preference storage", () => {
  it("returns null when empty and writes/reads sanitized preferences", () => {
    const storage = memoryStorage();
    expect(readStoredMotionPreferences(storage)).toBeNull();
    const prefs = mergeMotionPreferences(defaultMotionPreferences(), {
      mode: "minimal",
      categories: { media: "off" },
    });
    writeStoredMotionPreferences(prefs, storage);
    expect(readStoredMotionPreferences(storage)).toEqual(prefs);
  });

  it("removes the key when preferences equal defaults", () => {
    const storage = memoryStorage();
    writeStoredMotionPreferences({ ...defaultMotionPreferences(), mode: "full" }, storage);
    expect(Object.keys(storage.dump())).toEqual([MOTION_STORAGE_KEY]);
    writeStoredMotionPreferences(defaultMotionPreferences(), storage);
    expect(storage.dump()).toEqual({});
  });

  it("patches stored preferences and ignores corrupted storage", () => {
    const storage = memoryStorage();
    const patched = patchStoredMotionPreferences({ mode: "minimal" }, storage);
    expect(patched.mode).toBe("minimal");
    storage.setItem(MOTION_STORAGE_KEY, "{oops");
    expect(readStoredMotionPreferences(storage)).toBeNull();
    expect(patchStoredMotionPreferences({ mode: "full" }, storage).mode).toBe("full");
  });

  it("tolerates unavailable storage", () => {
    const broken = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    expect(readStoredMotionPreferences(broken)).toBeNull();
    expect(() => writeStoredMotionPreferences(defaultMotionPreferences(), broken)).not.toThrow();
  });
});
