import { describe, expect, it } from "vitest";
import { detectFileFamily, randomObjectKey, isValidExt } from "@/server/storage";

describe("file signature detection (magic bytes)", () => {
  it("detects PNG", () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    expect(detectFileFamily(png)).toBe("image");
  });

  it("detects JPEG", () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
    expect(detectFileFamily(jpeg)).toBe("image");
  });

  it("detects ZIP", () => {
    const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(detectFileFamily(zip)).toBe("zip");
  });

  it("detects PDF", () => {
    const pdf = Buffer.from("%PDF-1.7\n" + "x".repeat(20));
    expect(detectFileFamily(pdf)).toBe("pdf");
  });

  it("detects executable content as rejected", () => {
    const elf = Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.alloc(12)]);
    expect(detectFileFamily(elf)).toBe("other");
  });

  it("detects plain text", () => {
    expect(detectFileFamily(Buffer.from("hello, this is a plain text file"))).toBe("text");
  });

  it("rejects too-short buffers", () => {
    expect(detectFileFamily(Buffer.from([1, 2, 3]))).toBeNull();
  });
});

describe("storage keys", () => {
  it("generates unpredictable keys that never include the original filename", () => {
    const key = randomObjectKey("../../etc/passwd.png");
    expect(key).toMatch(/^\d{4}\/\d{2}\/[0-9a-f]{32}\.png$/);
    expect(key).not.toContain("passwd");
    const key2 = randomObjectKey("../../etc/passwd.png");
    expect(key).not.toEqual(key2);
  });

  it("rejects disallowed extensions", () => {
    expect(isValidExt("png")).toBe(true);
    expect(isValidExt("exe")).toBe(false);
    expect(isValidExt("sh")).toBe(false);
    expect(isValidExt("php")).toBe(false);
  });

  it("drops path characters from extensions", () => {
    const key = randomObjectKey("file.pn%g");
    expect(key).not.toContain("%");
  });
});
