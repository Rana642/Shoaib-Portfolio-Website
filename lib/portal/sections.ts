import { BedDouble, Building2, CalendarDays, ChartLine, CircleDashed, Contact, FileText, Inbox, KeyRound, LayoutDashboard, Megaphone, MessageCircle, Share2, UserCircle, Users, Zap, MapPin, ThumbsUp } from "lucide-react";
import type { Section, SectionItem } from "@/lib/dashboard/sections";

/**
 * The client portal's sections — same Meta Business Suite pattern as the
 * dashboard (lib/dashboard/sections.ts). Each person only gets the pages
 * their features allow; empty sections disappear, and a section left with
 * one page is just a link (no menu of its own).
 */
export type PortalLink =
  | "whatsapp"
  | "wa_overview"
  | "wa_broadcasts"
  | "wa_templates"
  | "wa_automation"
  | "bookings"
  | "inquiries"
  | "contacts"
  | "passwords"
  | "planner"
  | "stories"
  | "facebook"
  | "linkedin"
  | "google_business"
  | "insights"
  | "intakes"
  | "businesses"
  | "team";

const P = "/portal";
const ITEM: Record<PortalLink, SectionItem> = {
  whatsapp: { href: `${P}/whatsapp`, label: "Inbox", icon: MessageCircle },
  wa_overview: { href: `${P}/whatsapp/overview`, label: "Overview", icon: LayoutDashboard },
  wa_broadcasts: { href: `${P}/whatsapp/broadcasts`, label: "Broadcasts", icon: Megaphone },
  wa_templates: { href: `${P}/whatsapp/templates`, label: "Templates", icon: FileText },
  wa_automation: { href: `${P}/whatsapp/automation`, label: "Automation", icon: Zap },
  bookings: { href: `${P}/bookings`, label: "Bookings", icon: BedDouble },
  inquiries: { href: `${P}/inquiries`, label: "Inquiries", icon: Inbox },
  contacts: { href: `${P}/contacts`, label: "Contacts", icon: Contact },
  planner: { href: `${P}/planner`, label: "Planner", icon: CalendarDays },
  // Reached from the Planner's Posts / Stories side toggle, not a tab.
  stories: { href: `${P}/stories`, label: "Stories", icon: CircleDashed, hidden: true },
  linkedin: { href: `${P}/linkedin`, label: "LinkedIn Pages", icon: Share2 },
  facebook: { href: `${P}/facebook`, label: "Facebook & Instagram", icon: ThumbsUp },
  google_business: { href: `${P}/google-business`, label: "Google Business", icon: MapPin },
  insights: { href: `${P}/insights`, label: "Insights", icon: ChartLine },
  passwords: { href: `${P}/passwords`, label: "Passwords", icon: KeyRound },
  intakes: { href: `${P}/intakes`, label: "Intake forms", icon: FileText },
  businesses: { href: `${P}/businesses`, label: "Businesses", icon: Building2 },
  team: { href: `${P}/team`, label: "Team", icon: Users },
};

const LAYOUT: { key: string; label: string; icon: Section["icon"]; description: string; links: PortalLink[] }[] = [
  {
    key: "whatsapp",
    label: "WhatsApp",
    icon: MessageCircle,
    description: "Your WhatsApp chats, numbers at a glance, templates and automatic replies.",
    links: ["whatsapp", "wa_overview", "wa_broadcasts", "wa_templates", "wa_automation"],
  },
  { key: "contacts", label: "Contacts", icon: Contact, description: "Everyone who contacted you, saved in one place.", links: ["contacts"] },
  {
    key: "bookings",
    label: "Bookings",
    icon: BedDouble,
    description: "Bookings and inquiries from your website.",
    links: ["bookings", "inquiries"],
  },
  {
    key: "planner",
    label: "Planner",
    icon: CalendarDays,
    description: "Your social media calendar, connected accounts and how they perform.",
    links: ["planner", "stories", "facebook", "linkedin", "google_business", "insights"],
  },
  {
    key: "account",
    label: "Account",
    icon: UserCircle,
    description: "Passwords, forms and who can use this portal.",
    links: ["businesses", "passwords", "intakes", "team"],
  },
];

export function portalSections(links: PortalLink[]): Section[] {
  return LAYOUT.map((l) => {
    const items = l.links.filter((k) => links.includes(k)).map((k) => ITEM[k]);
    return {
      key: `portal-${l.key}`,
      label: l.label,
      icon: l.icon,
      description: l.description,
      match: items.map((i) => i.href),
      groups: [{ title: l.label, items }],
    };
  }).filter((s) => s.groups[0].items.length > 0);
}
