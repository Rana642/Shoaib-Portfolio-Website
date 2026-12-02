/**
 * The site's public origin (https://adsbyshoaib.com) for links that leave the
 * server: OAuth redirect_uri values, and redirects back to the dashboard or its
 * login. On Hostinger, `request.url` carries the internal bind address
 * (https://0.0.0.0:3000), so it must not be used for these. NEXT_PUBLIC_SITE_URL
 * is set in production; locally (unset) the request's own origin is right.
 * Dashboard paths on the public origin are sent on to admin.adsbyshoaib.com by
 * the Cloudflare Worker; /api paths are forwarded there.
 */
export function publicOrigin(request: Request): string {
  const site = (process.env.NEXT_PUBLIC_SITE_URL || "").replace(/\/+$/, "");
  if (site && !/\/\/(localhost|0\.0\.0\.0|127\.0\.0\.1)\b/.test(site)) return site;
  return new URL(request.url).origin;
}
