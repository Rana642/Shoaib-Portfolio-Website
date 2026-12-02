import { publicOrigin } from "@/lib/public-origin";
import { NextResponse } from "next/server";
import { getAdminUser } from "@/lib/dashboard/auth";
import { GRAPH_BASE } from "@/lib/social-fb";
import { connectFacebookAccount, refreshFacebookPageTokens } from "@/lib/social-accounts";
import { releaseHeldPosts } from "@/lib/social-connection-hold";

/** Redirect target for the Planner's Facebook Login for Business flow (the
 *  Valid OAuth Redirect URI to register on the "Ads by Shoaib" app). Trades
 *  the auth code for a short-lived User token, then hands off to the exact
 *  same connectFacebookAccount() the manual-paste form already used —
 *  long-lived exchange, storage, and Page/Instagram discovery all reused
 *  as-is. Discovered Pages aren't returned here (this is a plain redirect,
 *  not a page); go to /dashboard/social and use the existing "Refresh
 *  pages" action to see them and map to projects. */
export async function GET(request: Request) {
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

  const appId = process.env.META_APP_ID || "";
  const appSecret = process.env.META_APP_SECRET || "";
  if (!appId || !appSecret) {
    return NextResponse.json({ error: "META_APP_ID / META_APP_SECRET are not configured." }, { status: 500 });
  }

  try {
    const tokenUrl = new URL(`${GRAPH_BASE}/oauth/access_token`);
    tokenUrl.searchParams.set("client_id", appId);
    tokenUrl.searchParams.set("client_secret", appSecret);
    tokenUrl.searchParams.set("redirect_uri", `${publicOrigin(request)}/api/social/facebook-oauth-callback`);
    tokenUrl.searchParams.set("code", code);
    const res = await fetch(tokenUrl.toString());
    const body = (await res.json()) as { access_token?: string; error?: { message?: string } };
    if (!res.ok || !body.access_token) {
      throw new Error(body.error?.message || `Token exchange failed (HTTP ${res.status})`);
    }

    await connectFacebookAccount(body.access_token, slot);
    // Pages already on projects get fresh tokens too (dead ones otherwise linger).
    await refreshFacebookPageTokens().catch(() => {});
    // Posts held while the login was blocked can go out on the next run.
    await releaseHeldPosts().catch(() => {});
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Connect failed.");
  }

  return NextResponse.redirect(new URL("/dashboard/social?fb=connected", publicOrigin(request)));
}
