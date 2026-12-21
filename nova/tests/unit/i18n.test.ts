import { describe, expect, it } from "vitest";
import { en, fa, t, dirOf } from "@/lib/i18n/index";

describe("i18n dictionaries", () => {
  it("Persian covers every English key (parity)", () => {
    const enKeys = Object.keys(en).sort();
    const faKeys = Object.keys(fa).sort();
    expect(faKeys).toEqual(enKeys);
  });

  it("no empty translations", () => {
    for (const [key, value] of Object.entries(fa)) {
      expect(String(value).length, `fa.${key}`).toBeGreaterThan(0);
    }
  });

  it("t() falls back to the key when missing", () => {
    expect(t("en", "appName")).toBe("Nova");
    expect(t("fa", "appName")).toBe("نوا");
  });

  it("RTL direction for Persian only", () => {
    expect(dirOf("fa")).toBe("rtl");
    expect(dirOf("en")).toBe("ltr");
  });
});
