import { Bricolage_Grotesque, Instrument_Sans } from "next/font/google";

/** Headings and big numbers (design system v2, 2026-12-01). Variable weight + optical size. */
export const headingFont = Bricolage_Grotesque({
  subsets: ["latin"],
  axes: ["opsz"],
  variable: "--font-heading",
  display: "swap",
});

/** Body, labels, buttons, forms. */
export const bodyFont = Instrument_Sans({
  subsets: ["latin"],
  variable: "--font-body",
  display: "swap",
});
