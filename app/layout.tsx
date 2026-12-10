import type { Metadata } from "next";
import { Analytics as VercelAnalytics } from "@vercel/analytics/next";
import { headingFont, bodyFont } from "./fonts";
import JsonLd from "@/components/shared/JsonLd";
import { organizationSchema } from "@/lib/schema";
import { SITE_IS_LIVE } from "@/lib/seo";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL("https://adsbyshoaib.com"),
  title: {
    default: "Ads by Shoaib — Performance Marketing by Shoaib Nabi Noor",
    template: "%s — Ads by Shoaib",
  },
  description:
    "Independent performance marketing practice led by Shoaib Nabi Noor — turning strategy, targeting, and creative into leads, bookings, and sales across Meta, Google, YouTube, and TikTok.",
  // Fallback net — every page already sets this via lib/seo.ts pageMetadata(),
  // this covers any page that doesn't. Flip SITE_IS_LIVE, not this line.
  robots: SITE_IS_LIVE ? { index: true, follow: true } : { index: false, follow: false },
  // Pinterest website claim.
  verification: { other: { "p:domain_verify": "81060d283e233f2b704689dd2d8615f5" } },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${headingFont.variable} ${bodyFont.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col noise-overlay">
        <JsonLd data={organizationSchema()} />
        {/* display:contents, so layout is unchanged; print uses it to leave
            out anything a browser extension injects into the page. */}
        <div data-app-root className="contents">
          {children}
        </div>
        {/* Only on Vercel: elsewhere its /_vercel/insights script does not exist. */}
        {process.env.VERCEL ? <VercelAnalytics /> : null}
      </body>
    </html>
  );
}
