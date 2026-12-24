import type { Metadata } from "next";

/** Authenticated workspace is private and must not be indexed. */
export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return children;
}
