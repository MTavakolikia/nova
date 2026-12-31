import { describe, expect, it } from "vitest";
import {
  MIN_LEAD_MS,
  buildPresetDate,
  formatRelativeDay,
  fromLocalInputValue,
  toLocalInputValue,
  validateSchedule,
} from "@/features/scheduled-messages/schedule-utils";

describe("scheduled message helpers", () => {
  const now = new Date(2026, 5, 10, 10, 7, 30);

  it("builds presets in the future with sensible morning/evening times", () => {
    for (const key of ["later_today", "tomorrow", "tomorrow_morning", "tomorrow_evening"] as const) {
      const date = buildPresetDate(key, now);
      expect(date.getTime()).toBeGreaterThan(now.getTime());
    }
    const morning = buildPresetDate("tomorrow_morning", now);
    expect(morning.getHours()).toBe(9);
    expect(morning.getMinutes()).toBe(0);
    expect(morning.getDate()).toBe(11);
    const evening = buildPresetDate("tomorrow_evening", now);
    expect(evening.getHours()).toBe(18);
    expect(evening.getMinutes()).toBe(0);
  });

  it("rounds later-today forward instead of returning the past near midnight", () => {
    const late = new Date(2026, 5, 10, 23, 50, 0);
    const date = buildPresetDate("later_today", late);
    expect(date.getTime()).toBeGreaterThan(late.getTime() + MIN_LEAD_MS);
  });

  it("validates past, invalid, far-future and valid dates", () => {
    expect(validateSchedule(new Date(Number.NaN), now)).toMatch(/valid date/i);
    expect(validateSchedule(new Date(now.getTime() + 10_000), now)).toMatch(/future/i);
    expect(validateSchedule(new Date(now.getTime() + 11 * 365 * 24 * 60 * 60 * 1000), now)).toMatch(/far/i);
    expect(validateSchedule(new Date(now.getTime() + 60_000), now)).toBeNull();
  });

  it("round-trips datetime-local input values and responds to empty input", () => {
    const future = new Date(2026, 5, 12, 8, 5, 0);
    const local = toLocalInputValue(future);
    expect(local).toBe("2026-06-12T08:05");
    const parsed = fromLocalInputValue(local);
    expect(parsed.getFullYear()).toBe(2026);
    expect(parsed.getMonth()).toBe(5);
    expect(parsed.getDate()).toBe(12);
    expect(parsed.getHours()).toBe(8);
    expect(parsed.getMinutes()).toBe(5);
    expect(Number.isNaN(fromLocalInputValue("").getTime())).toBe(true);
  });

  it("formats relative day labels", () => {
    expect(formatRelativeDay(new Date(2026, 5, 11, 9, 0), now)).toBe("Tomorrow");
    expect(formatRelativeDay(new Date(2026, 5, 10, 23, 0), now)).toBe("Today");
  });
});
