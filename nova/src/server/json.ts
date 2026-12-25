import type { Prisma } from "@prisma/client";

/**
 * Defensive helpers for JSONB columns. Values are always written as JSON
 * objects/arrays through Prisma `Json` inputs and read back as parsed values.
 * The string fallback keeps older data/tests safe without reintroducing
 * stringified JSON storage.
 */
export function parseJsonObject(value: unknown): Record<string, unknown> {
  let candidate: unknown = value;
  if (typeof candidate === "string") {
    try {
      candidate = JSON.parse(candidate || "{}");
    } catch {
      return {};
    }
  }
  return candidate && typeof candidate === "object" && !Array.isArray(candidate)
    ? (candidate as Record<string, unknown>)
    : {};
}

export function parseJsonArray(value: unknown): unknown[] {
  let candidate: unknown = value;
  if (typeof candidate === "string") {
    try {
      candidate = JSON.parse(candidate || "[]");
    } catch {
      return [];
    }
  }
  return Array.isArray(candidate) ? candidate : [];
}

/** Convert a plain JS value into a serializable Prisma JSON input. */
export function jsonInput(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value ?? {})) as Prisma.InputJsonValue;
}
