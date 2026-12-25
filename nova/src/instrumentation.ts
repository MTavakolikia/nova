/**
 * Next.js instrumentation hook: validates environment configuration once when
 * the Node server starts, before the first request is handled.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { getEnv } = await import("@/lib/env");
    getEnv();
  }
}
