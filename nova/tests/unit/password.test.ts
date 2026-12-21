import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword, passwordStrengthIssues } from "@/server/auth/password";

describe("password hashing (argon2id)", () => {
  it("hashes and verifies a password", async () => {
    const hash = await hashPassword("CorrectHorse9!");
    expect(hash.startsWith("$argon2id$")).toBe(true);
    expect(await verifyPassword(hash, "CorrectHorse9!")).toBe(true);
    expect(await verifyPassword(hash, "wrong")).toBe(false);
  });

  it("produces unique salts per hash", async () => {
    const a = await hashPassword("SamePassword1!");
    const b = await hashPassword("SamePassword1!");
    expect(a).not.toEqual(b);
  });

  it("rejects malformed hashes without throwing", async () => {
    expect(await verifyPassword("not-a-hash", "x")).toBe(false);
  });
});

describe("password strength policy", () => {
  it("enforces length, case and digit requirements", () => {
    expect(passwordStrengthIssues("short")).toContain("Password must be at least 10 characters");
    expect(passwordStrengthIssues("alllowercase1")).toContain("Password must contain an uppercase letter");
    expect(passwordStrengthIssues("NOLOWERCASE1")).toContain("Password must contain a lowercase letter");
    expect(passwordStrengthIssues("NoDigitsHere!")).toContain("Password must contain a digit");
    expect(passwordStrengthIssues("Password123!")).toContain("Password is too common");
    expect(passwordStrengthIssues("S7rong&UniquePassphrase")).toEqual([]);
  });
});
