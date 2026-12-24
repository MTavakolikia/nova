import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV !== "production";

/**
 * Content Security Policy.
 *
 * Production uses a restrictive policy. `unsafe-eval` is required by the Next.js
 * dev overlay only and is dropped in production. Inline styles are permitted
 * because Tailwind's runtime style injection requires it; scripts are NOT
 * allowed to run from arbitrary origins. Tighten further with nonces if a
 * strict-dynamic rollout is validated.
 */
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  // No external image hosts are used; avatars and attachments are served from
  // /api/files on the same origin, so `https:` is unnecessary in img-src.
  "img-src 'self' blob: data:",
  "media-src 'self' blob: data:",
  "font-src 'self' data:",
  "connect-src 'self' ws: wss:",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(self), microphone=(self), geolocation=(self)" },
  { key: "X-DNS-Prefetch-Control", value: "off" },
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains; preload",
  },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  /**
   * Dev-server cross-origin protection (Next.js 15.3+): requests whose Origin
   * does not match the Host header are blocked for /_next assets, which breaks
   * the app when it is served behind a sandbox preview gateway (different
   * public domain, internal upstream Host). Wildcard-allow the gateway's
   * public preview domains. This only relaxes the DEV server — production
   * builds have no such protection and are gated by the CSP + CSRF layers.
   */
  allowedDevOrigins: ["*.space-z.ai", "*.space-z.cn", "*.z.ai"],
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
