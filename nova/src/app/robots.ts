import type { MetadataRoute } from "next";

/**
 * Crawler policy: the public landing and auth pages are indexable; the
 * authenticated workspace and API are not.
 */
export default function robots(): MetadataRoute.Robots {
  const base = (process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
  return {
    rules: [
      {
        userAgent: "*",
        allow: ["/", "/login", "/register"],
        disallow: ["/app", "/api/", "/join/"],
      },
    ],
    sitemap: `${base}/sitemap.xml`,
    host: base,
  };
}
