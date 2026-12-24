/**
 * Open-redirect protection for post-login `next` parameters.
 *
 * Only relative paths on this origin are accepted. Protocol-relative URLs
 * (`//evil.example`), backslash variants (`/\\evil.example`), absolute URLs,
 * and non-http(s) schemes are rejected.
 */
export function safeNextPath(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) return null;
  if (raw.includes("\\") || /[\u0000-\u001f\u007f]/.test(raw)) return null;
  try {
    const base = "https://nova.invalid";
    const url = new URL(raw, base);
    if (url.origin !== base) return null;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return null;
  }
}
