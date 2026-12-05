import { publicOrigin } from "@/lib/public-origin";
import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { getAdminUser } from "@/lib/dashboard/auth";
import { linkedinCompanyAuthorizeUrl } from "@/lib/social-linkedin";

// Read back by /api/social/linkedin-callback.
const STATE_COOKIE = "li_company_state";

/** Step 1 of connecting the LinkedIn login that discovers Company Pages: off
 *  to LinkedIn's consent screen. A random `state` is kept in a short-lived
 *  cookie and checked on the way back, so a forged callback can't attach
 *  someone else's LinkedIn account. */
export async function GET(request: Request) {
  const user = await getAdminUser();
  if (!user) return NextResponse.redirect(new URL("/dashboard/login", request.url));

  const state = randomBytes(16).toString("hex");
  try {
    const res = NextResponse.redirect(await linkedinCompanyAuthorizeUrl(publicOrigin(request), state));
    // The dashboard runs on admin.adsbyshoaib.com but LinkedIn returns to
    // adsbyshoaib.com/api/social/linkedin-callback, so the cookie must cover
    // both hosts (same domain as the login cookie, lib/auth-cookies.ts).
    const domain = process.env.NEXT_PUBLIC_AUTH_COOKIE_DOMAIN || undefined;
    res.cookies.set(STATE_COOKIE, state, { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 600, ...(domain ? { domain } : {}) });
    return res;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Couldn't start the LinkedIn sign-in.";
    return NextResponse.redirect(new URL(`/dashboard/social?li_company_error=${encodeURIComponent(message.slice(0, 300))}`, publicOrigin(request)));
  }
}
