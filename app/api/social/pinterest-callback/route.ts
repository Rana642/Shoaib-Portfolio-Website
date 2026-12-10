import { NextResponse, type NextRequest } from "next/server";
import { getAdminUser } from "@/lib/dashboard/auth";
import { publicOrigin } from "@/lib/public-origin";
import { connectPinterest, PINTEREST_STATE_COOKIE } from "@/lib/social-pinterest";

/** Pinterest's redirect target (registered on the "Ads by Shoaib Planner"
 *  app): saves the account on the project the sign-in started from. */
export async function GET(request: NextRequest) {
  const user = await getAdminUser();
  if (!user) return NextResponse.json({ error: "Unauthorized — log into /dashboard first, then connect Pinterest again." }, { status: 401 });

  const url = new URL(request.url);
  const [state, projectId] = (request.cookies.get(PINTEREST_STATE_COOKIE)?.value ?? "").split(".");
  const back = (key: string, value: string) => {
    const q = new URLSearchParams({ ...(projectId ? { project: projectId } : {}), [key]: value.slice(0, 300) });
    const res = NextResponse.redirect(new URL(`/dashboard/social?${q}`, publicOrigin(request)));
    const domain = process.env.NEXT_PUBLIC_AUTH_COOKIE_DOMAIN || undefined;
    res.cookies.delete({ name: PINTEREST_STATE_COOKIE, path: "/", ...(domain ? { domain } : {}) });
    return res;
  };

  if (url.searchParams.get("error")) return back("pinterest_error", url.searchParams.get("error_description") || "Pinterest sign-in was cancelled.");
  if (!state || !projectId || state !== url.searchParams.get("state")) return back("pinterest_error", "The sign-in link expired or didn't match. Please try Connect Pinterest again.");
  const code = url.searchParams.get("code");
  if (!code) return back("pinterest_error", "Pinterest didn't send back a sign-in code. Please try again.");
  try {
    return back("pinterest", await connectPinterest(projectId, code, publicOrigin(request)));
  } catch (error) {
    return back("pinterest_error", error instanceof Error ? error.message : "Connect failed.");
  }
}
