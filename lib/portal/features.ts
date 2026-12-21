/**
 * What the client portal can do, and who gets what. Access flows down:
 *  1. Shoaib turns features on per client (clients.portal_features) — the
 *     client's Owner(s) get exactly those.
 *  2. An Owner with "team" can add team members and give each a subset of
 *     the client's features (never "team" itself), optionally limited to
 *     some projects.
 * A member's effective features are always re-intersected with the
 * client's CURRENT features, so switching a feature off for a client takes
 * it away from the whole team at once.
 */

export const PORTAL_FEATURES = [
  { key: "intakes", label: "Fill intake forms", hint: "Set-up forms I send for their businesses." },
  { key: "planner", label: "See the content planner", hint: "Their scheduled and posted content." },
  { key: "uploads", label: "Upload graphics", hint: "Final, approved images straight onto the planner." },
  { key: "edit_posts", label: "Edit posts", hint: "Change a caption or the day and time, or delete a post that hasn't gone out (with the planner)." },
  { key: "publish_posts", label: "Publish now", hint: "Send a scheduled post out at once, after the same checks (with the planner)." },
  { key: "credentials", label: "Send accounts / logins", hint: "Send me logins or confirm access, encrypted." },
  { key: "whatsapp", label: "WhatsApp inbox", hint: "Their WhatsApp chats: reply to guests and mark bookings." },
  { key: "wa_overview", label: "WhatsApp overview", hint: "Their WhatsApp numbers at a glance: conversations, reply time and where contacts came from (with the WhatsApp inbox)." },
  { key: "wa_broadcasts", label: "WhatsApp marketing broadcasts", hint: "Send an approved message to guests who agreed to offers, and only them, with a daily limit." },
  { key: "wa_templates", label: "WhatsApp templates", hint: "See, create and delete the message templates of their WhatsApp number." },
  { key: "wa_automation", label: "WhatsApp automation", hint: "Automatic replies, follow-ups and quick replies for their WhatsApp number." },
  { key: "contacts", label: "Contacts", hint: "Their saved contact book: website guests, WhatsApp chats and people added by hand." },
  { key: "bookings", label: "See bookings", hint: "Website + WhatsApp bookings and which ad each came from." },
  { key: "linkedin", label: "Connect LinkedIn Pages", hint: "Sign in with LinkedIn and bring their Company Pages onto their businesses, so the planner can post to them." },
  { key: "facebook", label: "Connect Facebook and Instagram", hint: "Sign in with Facebook and bring their Pages, with the linked Instagram, onto their businesses. Until Meta approves the app, their profile needs a role on it first." },
  { key: "google_business", label: "Connect Google Business", hint: "Sign in with Google and choose the Business Profile the planner posts to." },
  { key: "reports", label: "See page insights", hint: "Followers, impressions, clicks and top posts of their connected LinkedIn Company Pages." },
  { key: "businesses", label: "Add businesses", hint: "The Owner can add their own businesses, up to 5 in all. You get an email each time." },
  { key: "team", label: "Add team members", hint: "The Owner can invite people and give them some of these." },
] as const;

export type PortalFeature = (typeof PORTAL_FEATURES)[number]["key"];

export const FEATURE_KEYS = PORTAL_FEATURES.map((f) => f.key) as PortalFeature[];

/** Features only an Owner has. */
const OWNER_ONLY: PortalFeature[] = ["team", "businesses"];

/** Features an Owner can pass on to a team member. */
export const DELEGABLE: PortalFeature[] = FEATURE_KEYS.filter((k) => !OWNER_ONLY.includes(k));

/** Features clients get unless Shoaib changes them. */
export const DEFAULT_CLIENT_FEATURES: PortalFeature[] = ["intakes", "credentials", "linkedin"];

export type PortalRole = "owner" | "member";

export function isFeature(key: string): key is PortalFeature {
  return (FEATURE_KEYS as string[]).includes(key);
}

export function featureLabel(key: string): string {
  return PORTAL_FEATURES.find((f) => f.key === key)?.label ?? key;
}

/** What someone can actually do right now. */
export function effectiveFeatures(role: PortalRole, clientFeatures: string[], memberPermissions: string[]): PortalFeature[] {
  const client = clientFeatures.filter(isFeature);
  if (role === "owner") return client;
  return client.filter((f) => DELEGABLE.includes(f) && memberPermissions.includes(f));
}
