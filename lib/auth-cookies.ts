/**
 * The dashboard (admin) and the client portal keep their Supabase sessions
 * in SEPARATE cookies, so the admin and a portal login can be signed in in
 * the same browser at once without one replacing the other. The portal keeps
 * Supabase's default cookie name (existing client sessions stay valid); the
 * dashboard uses its own.
 */
export type AuthArea = "dashboard" | "portal";

export const DASHBOARD_AUTH_COOKIE = "sb-adsbyshoaib-dashboard-auth";

/**
 * Extra Supabase client options for an area's session cookie. `isSingleton:
 * false` matters in the browser: @supabase/ssr otherwise hands back the FIRST
 * client it made and ignores these options, so a portal client could end up
 * writing the dashboard login into the portal cookie (or the reverse).
 */
/**
 * Production sets NEXT_PUBLIC_AUTH_COOKIE_DOMAIN=.adsbyshoaib.com so a login on
 * admin.adsbyshoaib.com is also sent to adsbyshoaib.com/api/... (OAuth callbacks
 * registered on the public domain reach the admin host through Cloudflare and
 * still see who is signed in). Unset locally: host-only cookies, as before.
 */
const COOKIE_DOMAIN = process.env.NEXT_PUBLIC_AUTH_COOKIE_DOMAIN || undefined;

export function authCookieOptions(area: AuthArea): { cookieOptions?: { name?: string; domain?: string }; isSingleton: false } {
  const domain = COOKIE_DOMAIN ? { domain: COOKIE_DOMAIN } : {};
  return area === "dashboard"
    ? { cookieOptions: { name: DASHBOARD_AUTH_COOKIE, ...domain }, isSingleton: false }
    : { ...(COOKIE_DOMAIN ? { cookieOptions: domain } : {}), isSingleton: false };
}
