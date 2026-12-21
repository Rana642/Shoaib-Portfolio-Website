import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { can, getPortalUser } from "@/lib/portal/auth";
import { PORTAL_FB_STATE_COOKIE, newPortalFbState } from "@/lib/portal/facebook-state";
import { publicOrigin } from "@/lib/public-origin";
import { facebookAuthorizeUrl } from "@/lib/social-fb";

/** The client portal's "Connect with Facebook": the dashboard's Planner app and
 *  registered callback (/api/social/facebook-oauth-callback), told apart by its state. */
export async function GET(request: Request) {
  const origin = publicOrigin(request);
  const ctx = await getPortalUser();
  if (!ctx) return NextResponse.redirect(new URL("/portal/login", origin));
  if (!can(ctx, "facebook")) return NextResponse.redirect(new URL("/portal", origin));
  if (!process.env.META_APP_ID) {
    return NextResponse.redirect(new URL(`/portal/facebook?error=${encodeURIComponent("The Facebook sign-in couldn't start. Please try again later.")}`, origin));
  }
  const { state, cookie } = newPortalFbState(randomBytes(16).toString("hex"));
  const res = NextResponse.redirect(facebookAuthorizeUrl(origin, state));
  // The portal and the public callback host share this cookie domain.
  const domain = process.env.NEXT_PUBLIC_AUTH_COOKIE_DOMAIN || undefined;
  res.cookies.set(PORTAL_FB_STATE_COOKIE, cookie, { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 600, ...(domain ? { domain } : {}) });
  return res;
}
