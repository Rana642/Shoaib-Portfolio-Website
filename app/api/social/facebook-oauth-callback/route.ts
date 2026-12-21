import { publicOrigin } from "@/lib/public-origin";
import { NextResponse, type NextRequest } from "next/server";
import { getAdminUser } from "@/lib/dashboard/auth";
import { GRAPH_BASE } from "@/lib/social-fb";
import { connectFacebookAccount, refreshFacebookPageTokens } from "@/lib/social-accounts";
import { can, getPortalUser } from "@/lib/portal/auth";
import { connectPortalFacebook } from "@/lib/portal/facebook";
import { PORTAL_FB_STATE_COOKIE, isPortalFbState, portalFbStateMatches } from "@/lib/portal/facebook-state";
import { releaseHeldPosts } from "@/lib/social-connection-hold";

/** Redirect target for the Planner's Facebook Login for Business flow (the
 *  Valid OAuth Redirect URI to register on the "Ads by Shoaib" app). Trades
 *  the auth code for a short-lived User token, then hands off to the exact
 *  same connectFacebookAccount() the manual-paste form already used —
 *  long-lived exchange, storage, and Page/Instagram discovery all reused
 *  as-is. Discovered Pages aren't returned here (this is a plain redirect,
 *  not a page); go to /dashboard/social and use the existing "Refresh
 *  pages" action to see them and map to projects. */
export async function GET(request: NextRequest) {
  if (isPortalFbState(new URL(request.url).searchParams.get("state"))) return portalCallback(request);

  const user = await getAdminUser();
  if (!user) {
    return NextResponse.json(
      { error: "Unauthorized — log into /dashboard first, then retry the connect link." },
      { status: 401 }
    );
  }

  const url = new URL(request.url);
  const slot = url.searchParams.get("state") === "slot2" ? 2 : 1;
  const fail = (message: string) => NextResponse.redirect(new URL(`/dashboard/social?fb_error=${encodeURIComponent(message.slice(0, 300))}`, publicOrigin(request)));
  const code = url.searchParams.get("code");
  const errorParam = url.searchParams.get("error");
  if (errorParam) return fail(url.searchParams.get("error_description") || errorParam);
  if (!code) return fail("Facebook didn't send back a login code. Please try again.");

  try {
    await connectFacebookAccount(await exchangeCode(code, publicOrigin(request)), slot);
    // Pages already on projects get fresh tokens too (dead ones otherwise linger).
    await refreshFacebookPageTokens().catch(() => {});
    // Posts held while the login was blocked can go out on the next run.
    await releaseHeldPosts().catch(() => {});
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Connect failed.");
  }

  return NextResponse.redirect(new URL("/dashboard/social?fb=connected", publicOrigin(request)));
}

/** The client portal's half: that client's own login, saved apart from the dashboard's. */
async function portalCallback(request: NextRequest) {
  const origin = publicOrigin(request);
  const params = new URL(request.url).searchParams;
  const back = (q: string) => {
    const res = NextResponse.redirect(new URL(`/portal/facebook?${q}`, origin));
    // Same domain the authorize route set it on, or the delete misses it.
    const domain = process.env.NEXT_PUBLIC_AUTH_COOKIE_DOMAIN || undefined;
    res.cookies.delete({ name: PORTAL_FB_STATE_COOKIE, path: "/", ...(domain ? { domain } : {}) });
    return res;
  };
  const fail = (message: string) => back(`error=${encodeURIComponent(message.slice(0, 300))}`);

  const ctx = await getPortalUser();
  if (!ctx) return NextResponse.redirect(new URL("/portal/login", origin));
  if (!can(ctx, "facebook")) return NextResponse.redirect(new URL("/portal", origin));
  if (!portalFbStateMatches(params.get("state"), request.cookies.get(PORTAL_FB_STATE_COOKIE)?.value)) {
    return fail("The sign-in expired or didn't match. Please connect Facebook again.");
  }
  if (params.get("error")) return fail("The Facebook sign-in was cancelled.");
  const code = params.get("code");
  if (!code) return fail("Facebook didn't send back a sign-in code. Please try again.");
  try {
    await connectPortalFacebook(ctx.clientId, await exchangeCode(code, origin));
    await releaseHeldPosts().catch(() => {});
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Connect failed.");
  }
  return back("connected=1");
}

/** Trades Facebook's sign-in code for a short-lived User token. */
async function exchangeCode(code: string, origin: string): Promise<string> {
  const appId = process.env.META_APP_ID || "";
  const appSecret = process.env.META_APP_SECRET || "";
  if (!appId || !appSecret) throw new Error("META_APP_ID / META_APP_SECRET are not configured.");
  const tokenUrl = new URL(`${GRAPH_BASE}/oauth/access_token`);
  tokenUrl.searchParams.set("client_id", appId);
  tokenUrl.searchParams.set("client_secret", appSecret);
  tokenUrl.searchParams.set("redirect_uri", `${origin}/api/social/facebook-oauth-callback`);
  tokenUrl.searchParams.set("code", code);
  const res = await fetch(tokenUrl.toString());
  const body = (await res.json()) as { access_token?: string; error?: { message?: string } };
  if (!res.ok || !body.access_token) {
    throw new Error(body.error?.message || `Token exchange failed (HTTP ${res.status})`);
  }
  return body.access_token;
}
