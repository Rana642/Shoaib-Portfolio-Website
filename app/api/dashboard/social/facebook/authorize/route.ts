import { publicOrigin } from "@/lib/public-origin";
import { NextResponse } from "next/server";
import { getAdminUser } from "@/lib/dashboard/auth";
import { GRAPH_BASE } from "@/lib/social-fb";

/** Step 1 of the redirect-based Facebook connect flow for the social
 *  Planner's "Ads by Shoaib" app — replaces manually pasting a token from
 *  Graph API Explorer with a real "Facebook Login for Business" flow.
 *  Not per-project: Shoaib is admin on every client's Page under his own
 *  personal login, so one connect discovers every Page (and linked
 *  Instagram Business account) at once — same model connectFacebookAccount
 *  already assumes (see lib/social-accounts.ts). */
export async function GET(request: Request) {
  const user = await getAdminUser();
  if (!user) return NextResponse.redirect(new URL("/dashboard/login", request.url));

  const appId = process.env.META_APP_ID || "";
  if (!appId) return NextResponse.json({ error: "META_APP_ID is not configured." }, { status: 500 });

  const url = new URL(request.url);
  const authorizeUrl = new URL(`${GRAPH_BASE.replace("graph.facebook.com", "www.facebook.com")}/dialog/oauth`);
  authorizeUrl.searchParams.set("client_id", appId);
  authorizeUrl.searchParams.set("redirect_uri", `${publicOrigin(request)}/api/social/facebook-oauth-callback`);
  authorizeUrl.searchParams.set(
    "scope",
    // Only what the app calls — Meta App Review rejects permissions it can't
    // see in use (pages_manage_engagement dropped 2026-10-28: no comment
    // replies or moderation here). business_management: Pages a client's
    // Business portfolio shares with us only list in /me/accounts with it.
    // pages_read_user_content is back (2026-10-31): Insights reads each post's
    // comment count, which is user content — dropping it broke Facebook
    // insights (#10) for every Page whose token came from a fresh login.
    "pages_show_list,pages_manage_posts,pages_read_engagement,pages_read_user_content,instagram_basic,instagram_content_publish,instagram_manage_insights,business_management,read_insights"
  );
  authorizeUrl.searchParams.set("response_type", "code");
  // ?slot=2 connects the second Facebook profile (see connectFacebookAccount).
  authorizeUrl.searchParams.set("state", url.searchParams.get("slot") === "2" ? "slot2" : "slot1");

  return NextResponse.redirect(authorizeUrl.toString());
}
