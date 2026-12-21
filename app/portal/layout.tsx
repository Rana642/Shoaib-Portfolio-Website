import type { Metadata } from "next";

export const metadata: Metadata = {
  title: { default: "Business portal", template: "%s — Business portal" },
  robots: { index: false, follow: false },
  // A browser's automatic translation rewrites the page under React and can crash it.
  other: { google: "notranslate" },
};

/** The client portal: a private area for clients, separate from both the
 *  marketing site and Shoaib's dashboard (see proxy.ts for the guard). */
export default function PortalLayout({ children }: { children: React.ReactNode }) {
  return <div translate="no" className="notranslate min-h-screen bg-cloud text-ink">{children}</div>;
}
