import { describe, expect, it } from "vitest";
import {
  APPEARANCE_ACCENTS,
  APPEARANCE_DENSITIES,
  APPEARANCE_FONT_SIZES,
  APPEARANCE_STORAGE_KEY,
  applyAppearance,
  buildAppearanceBootScript,
  defaultAppearancePreferences,
  sanitizeAppearancePreferences,
} from "@/shared/appearance/appearance";
import {
  APPEARANCE_ACCENT_LABELS,
  APPEARANCE_COPY,
  APPEARANCE_DENSITY_LABELS,
  APPEARANCE_FONT_SIZE_LABELS,
  appearanceCopy,
  appearanceLabel,
} from "@/shared/appearance/appearance-labels";

describe("appearance preferences", () => {
  it("defaults to indigo, comfortable density and medium font", () => {
    expect(defaultAppearancePreferences()).toEqual({
      accent: "indigo",
      density: "comfortable",
      fontSize: "medium",
    });
  });

  it("sanitizes invalid input field-by-field", () => {
    expect(sanitizeAppearancePreferences(null)).toEqual(defaultAppearancePreferences());
    expect(sanitizeAppearancePreferences("nope")).toEqual(defaultAppearancePreferences());
    expect(
      sanitizeAppearancePreferences({ accent: "violet", density: "spacious", fontSize: "large" })
    ).toEqual({ accent: "violet", density: "comfortable", fontSize: "large" });
    expect(sanitizeAppearancePreferences({ accent: "neon", density: "compact" })).toEqual({
      accent: "indigo",
      density: "compact",
      fontSize: "medium",
    });
  });

  it("accepts every declared preset", () => {
    for (const accent of APPEARANCE_ACCENTS) {
      expect(sanitizeAppearancePreferences({ accent }).accent).toBe(accent);
    }
    for (const density of APPEARANCE_DENSITIES) {
      expect(sanitizeAppearancePreferences({ density }).density).toBe(density);
    }
    for (const fontSize of APPEARANCE_FONT_SIZES) {
      expect(sanitizeAppearancePreferences({ fontSize }).fontSize).toBe(fontSize);
    }
  });

  it("applies data attributes to the document root", () => {
    const attrs: Record<string, string> = {};
    const root = {
      setAttribute: (key: string, value: string) => {
        attrs[key] = value;
      },
    } as unknown as HTMLElement;
    const result = applyAppearance({ accent: "emerald", density: "compact", fontSize: "large" }, root);
    expect(result).toEqual({ accent: "emerald", density: "compact", fontSize: "large" });
    expect(attrs).toEqual({
      "data-accent": "emerald",
      "data-density": "compact",
      "data-font-size": "large",
    });
  });

  it("boot script restores presets before first paint", () => {
    const script = buildAppearanceBootScript();
    expect(script).toContain(APPEARANCE_STORAGE_KEY);
    expect(script).toContain("data-accent");
    expect(script).toContain("data-density");
    expect(script).toContain("data-font-size");
    for (const accent of APPEARANCE_ACCENTS) expect(script).toContain(accent);
  });

  it("provides English and Persian labels for every option", () => {
    for (const accent of APPEARANCE_ACCENTS) {
      expect(appearanceLabel(APPEARANCE_ACCENT_LABELS[accent], "en")).toBeTruthy();
      expect(appearanceLabel(APPEARANCE_ACCENT_LABELS[accent], "fa")).toBeTruthy();
    }
    for (const density of APPEARANCE_DENSITIES) {
      expect(appearanceLabel(APPEARANCE_DENSITY_LABELS[density], "en")).toBeTruthy();
      expect(appearanceLabel(APPEARANCE_DENSITY_LABELS[density], "fa")).toBeTruthy();
    }
    for (const size of APPEARANCE_FONT_SIZES) {
      expect(appearanceLabel(APPEARANCE_FONT_SIZE_LABELS[size], "en")).toBeTruthy();
      expect(appearanceLabel(APPEARANCE_FONT_SIZE_LABELS[size], "fa")).toBeTruthy();
    }
    for (const key of Object.keys(APPEARANCE_COPY)) {
      expect(appearanceCopy(key, "en")).toBeTruthy();
      expect(appearanceCopy(key, "fa")).toBeTruthy();
    }
  });
});
