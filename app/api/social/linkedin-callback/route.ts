import { publicOrigin } from "@/lib/public-origin";
import { NextResponse, type NextRequest } from "next/server";
import { getAdminUser } from "@/lib/dashboard/auth";
import { exchangeLinkedInCompanyCode } from "@/lib/social-linkedin";
import { connectLinkedInAccount } from "@/lib/social-accounts";
import { can, getPortalUser } from "@/lib/portal/auth";
import { connectPortalLinkedIn } from "@/lib/portal/linkedin";
import { PORTAL_LI_STATE_COOKIE } from "@/lib/portal/linkedin-state";

const STATE_COOKIE = "li_company_state";

const cookieDomain = () => process.env.NEXT_PUBLIC_AUTH_COOKIE_DOMAIN || undefined;

/**
 * LinkedIn's redirect target for the Company Page login — registered as an
 * Authorized redirect URL on the "Ads by Shoaib" LinkedIn app. Two callers:
 *  - the dashboard (state in li_company_state): saves Shoaib's member token,
 *    refreshes it on Pages already imported, then lands on Connections,
 *    which opens "Import LinkedIn Pages" straight away;
 *  - the client portal (state in li_portal_state): saves that client's own
 *    login and lands on the portal's LinkedIn Pages screen.
 */
export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const state = url.searchParams.get("state");
  const portalState = request.cookies.get(PORTAL_LI_STATE_COOKIE)?.value;
  if (state && portalState && state === portalState) return portalCallback(request, url);

  const user = await getAdminUser();
  if (!user) return NextResponse.json({ error: "Unauthorized — log into /dashboard first, then retry the connect link." }, { status: 401 });

  const back = (q: string) => {
    const res = NextResponse.redirect(new URL(`/dashboard/social?${q}`, publicOrigin(request)));
    // Same domain the authorize route set it on, or the delete misses it.
    const domain = cookieDomain();
    res.cookies.delete({ name: STATE_COOKIE, path: "/", ...(domain ? { domain } : {}) });
    return res;
  };
  const fail = (message: string) => back(`li_company_error=${encodeURIComponent(message.slice(0, 300))}`);

  if (url.searchParams.get("error")) return fail(url.searchParams.get("error_description") || "LinkedIn sign-in was cancelled.");
  if (!state || state !== request.cookies.get(STATE_COOKIE)?.value) return fail("The sign-in link expired or didn't match. Please try Connect with LinkedIn again.");
  const code = url.searchParams.get("code");
  if (!code) return fail("LinkedIn didn't send back a sign-in code. Please try again.");

  try {
    const { accessToken, expiresIn } = await exchangeLinkedInCompanyCode(code, publicOrigin(request));
    await connectLinkedInAccount(accessToken, expiresIn);
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Connect failed.");
  }
  return back("li_company=connected");
}

/** The client portal's half: the state already matched its cookie. */
async function portalCallback(request: NextRequest, url: URL) {
  const back = (q: string) => {
    const res = NextResponse.redirect(new URL(`/portal/linkedin?${q}`, publicOrigin(request)));
    const domain = cookieDomain();
    res.cookies.delete({ name: PORTAL_LI_STATE_COOKIE, path: "/", ...(domain ? { domain } : {}) });
    return res;
  };
  const fail = (message: string) => back(`error=${encodeURIComponent(message.slice(0, 300))}`);

  const ctx = await getPortalUser();
  if (!ctx) return NextResponse.redirect(new URL("/portal/login", publicOrigin(request)));
  if (!can(ctx, "linkedin")) return fail("Connecting LinkedIn isn't switched on for you.");
  if (url.searchParams.get("error")) return fail(url.searchParams.get("error_description") || "LinkedIn sign-in was cancelled.");
  const code = url.searchParams.get("code");
  if (!code) return fail("LinkedIn didn't send back a sign-in code. Please try again.");

  try {
    const { accessToken, expiresIn } = await exchangeLinkedInCompanyCode(code, publicOrigin(request));
    await connectPortalLinkedIn(ctx.clientId, accessToken, expiresIn);
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Connect failed.");
  }
  return back("connected=1");
}
