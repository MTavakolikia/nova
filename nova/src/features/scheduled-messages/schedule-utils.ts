/** Pure scheduling helpers shared by the composer, scheduling modal and tests. */

export type SchedulePresetKey = "later_today" | "tomorrow" | "tomorrow_morning" | "tomorrow_evening" | "custom";

export const SCHEDULE_PRESETS: Array<{ key: Exclude<SchedulePresetKey, "custom">; label: string }> = [
  { key: "later_today", label: "Later today" },
  { key: "tomorrow", label: "Tomorrow" },
  { key: "tomorrow_morning", label: "Tomorrow morning" },
  { key: "tomorrow_evening", label: "Tomorrow evening" },
];

export const MIN_LEAD_MS = 30_000;

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function roundUpToQuarter(date: Date): Date {
  const d = new Date(date);
  d.setSeconds(0, 0);
  const minutes = d.getMinutes();
  const add = (15 - (minutes % 15)) % 15;
  d.setMinutes(minutes + add);
  return d;
}

function atLocalTime(day: Date, hours: number, minutes: number): Date {
  const d = new Date(day);
  d.setHours(hours, minutes, 0, 0);
  return d;
}

export function buildPresetDate(key: Exclude<SchedulePresetKey, "custom">, now: Date = new Date()): Date {
  if (key === "later_today") {
    const target = roundUpToQuarter(new Date(now.getTime() + 2 * 60 * 60 * 1000));
    const endOfDay = atLocalTime(now, 23, 45);
    const min = new Date(now.getTime() + 10 * 60 * 1000);
    if (target.getTime() <= min.getTime()) return roundUpToQuarter(min);
    if (target.getTime() > endOfDay.getTime()) {
      // If it's already too late in the day, fall back to the next available
      // slot early tomorrow rather than scheduling in the past.
      if (endOfDay.getTime() > min.getTime()) return endOfDay;
      return roundUpToQuarter(min);
    }
    return target;
  }
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (key === "tomorrow") {
    const sameTime = atLocalTime(tomorrow, now.getHours(), now.getMinutes());
    if (sameTime.getTime() <= now.getTime() + MIN_LEAD_MS) {
      return roundUpToQuarter(new Date(now.getTime() + 60 * 60 * 1000));
    }
    return roundUpToQuarter(sameTime);
  }
  if (key === "tomorrow_morning") return atLocalTime(tomorrow, 9, 0);
  return atLocalTime(tomorrow, 18, 0);
}

export function validateSchedule(date: Date, now: Date = new Date()): string | null {
  if (Number.isNaN(date.getTime())) return "Choose a valid date and time.";
  if (date.getTime() <= now.getTime() + MIN_LEAD_MS - 1) return "Schedule time must be in the future.";
  // Guard against absurdly far dates (10 years) from typos.
  if (date.getTime() > now.getTime() + 10 * 365 * 24 * 60 * 60 * 1000) return "Schedule time is too far in the future.";
  return null;
}

export function toLocalInputValue(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function fromLocalInputValue(value: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) return new Date(Number.NaN);
  const date = new Date(value);
  return date;
}

export function timeZoneLabel(now: Date = new Date()): string {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "local time";
    const offset = -now.getTimezoneOffset();
    const sign = offset >= 0 ? "+" : "-";
    const hours = Math.floor(Math.abs(offset) / 60);
    const mins = Math.abs(offset) % 60;
    return `${zone} (UTC${sign}${pad(hours)}:${pad(mins)})`;
  } catch {
    return "Local time";
  }
}

export function formatScheduleSummary(date: Date, locale: "en" | "fa" = "en"): string {
  try {
    return new Intl.DateTimeFormat(locale === "fa" ? "fa-IR" : undefined, {
      weekday: "short",
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(date);
  } catch {
    return date.toLocaleString();
  }
}

export function formatRelativeDay(date: Date, now: Date = new Date()): string {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const target = new Date(date);
  target.setHours(0, 0, 0, 0);
  const diffDays = Math.round((target.getTime() - start.getTime()) / (24 * 60 * 60 * 1000));
  if (diffDays === 0) return "Today";
  if (diffDays === 1) return "Tomorrow";
  if (diffDays > 1 && diffDays < 7) return target.toLocaleDateString(undefined, { weekday: "long" });
  return target.toLocaleDateString();
}
