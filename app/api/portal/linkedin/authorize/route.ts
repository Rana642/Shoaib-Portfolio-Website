import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { publicOrigin } from "@/lib/public-origin";
import { can, getPortalUser } from "@/lib/portal/auth";
import { linkedinCompanyAuthorizeUrl } from "@/lib/social-linkedin";
import { PORTAL_LI_STATE_COOKIE } from "@/lib/portal/linkedin-state";

/** The client portal's "Connect with LinkedIn": same LinkedIn app and the
 *  same registered callback as the dashboard (/api/social/linkedin-callback),
 *  told apart by its own state cookie. */
export async function GET(request: Request) {
  const ctx = await getPortalUser();
  if (!ctx) return NextResponse.redirect(new URL("/portal/login", publicOrigin(request)));
  if (!can(ctx, "linkedin")) return NextResponse.redirect(new URL("/portal", publicOrigin(request)));

  const state = randomBytes(16).toString("hex");
  try {
    const res = NextResponse.redirect(await linkedinCompanyAuthorizeUrl(publicOrigin(request), state));
    // The portal and the public callback host share this cookie domain.
    const domain = process.env.NEXT_PUBLIC_AUTH_COOKIE_DOMAIN || undefined;
    res.cookies.set(PORTAL_LI_STATE_COOKIE, state, { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 600, ...(domain ? { domain } : {}) });
    return res;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Couldn't start the LinkedIn sign-in.";
    return NextResponse.redirect(new URL(`/portal/linkedin?error=${encodeURIComponent(message.slice(0, 300))}`, publicOrigin(request)));
  }
}
