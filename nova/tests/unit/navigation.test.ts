import { describe, expect, it } from "vitest";
import { safeNextPath } from "@/lib/navigation";

describe("safeNextPath", () => {
  it("accepts same-origin relative paths with query and hash", () => {
    expect(safeNextPath("/app")).toBe("/app");
    expect(safeNextPath("/app?chat=abc#latest")).toBe("/app?chat=abc#latest");
    expect(safeNextPath("/join/token-123")).toBe("/join/token-123");
  });

  it("rejects protocol-relative, absolute, backslash and control-character payloads", () => {
    expect(safeNextPath("//evil.example/phish")).toBeNull();
    expect(safeNextPath("/\\evil.example")).toBeNull();
    expect(safeNextPath("https://evil.example")).toBeNull();
    expect(safeNextPath("http://evil.example/app")).toBeNull();
    expect(safeNextPath("javascript:alert(1)")).toBeNull();
    expect(safeNextPath("/app\\..\\evil")).toBeNull();
    expect(safeNextPath("/app\r\nSet-Cookie: x=1")).toBeNull();
    expect(safeNextPath("/\tevil")).toBeNull();
  });

  it("rejects empty, relative and non-string values", () => {
    expect(safeNextPath(null)).toBeNull();
    expect(safeNextPath(undefined)).toBeNull();
    expect(safeNextPath("")).toBeNull();
    expect(safeNextPath("app")).toBeNull();
    expect(safeNextPath("?next=/app")).toBeNull();
  });
});
