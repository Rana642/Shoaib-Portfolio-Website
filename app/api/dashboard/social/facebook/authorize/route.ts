import { publicOrigin } from "@/lib/public-origin";
import { NextResponse } from "next/server";
import { getAdminUser } from "@/lib/dashboard/auth";
import { facebookAuthorizeUrl } from "@/lib/social-fb";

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

  if (!process.env.META_APP_ID) return NextResponse.json({ error: "META_APP_ID is not configured." }, { status: 500 });

  const url = new URL(request.url);
  // ?slot=2 connects the second Facebook profile (see connectFacebookAccount).
  return NextResponse.redirect(facebookAuthorizeUrl(publicOrigin(request), url.searchParams.get("slot") === "2" ? "slot2" : "slot1"));
}
