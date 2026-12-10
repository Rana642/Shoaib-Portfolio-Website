import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { getAdminUser } from "@/lib/dashboard/auth";
import { publicOrigin } from "@/lib/public-origin";
import { pinterestAuthorizeUrl, PINTEREST_STATE_COOKIE } from "@/lib/social-pinterest";

/** Off to Pinterest's consent screen. A random state goes with it; the cookie
 *  keeps that state and the project, read back by /api/social/pinterest-callback. */
export async function GET(request: Request) {
  const user = await getAdminUser();
  if (!user) return NextResponse.redirect(new URL("/dashboard/login", publicOrigin(request)));
  const projectId = new URL(request.url).searchParams.get("project_id") ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(projectId)) return NextResponse.json({ error: "Missing project_id." }, { status: 400 });

  const state = randomBytes(16).toString("hex");
  try {
    const res = NextResponse.redirect(await pinterestAuthorizeUrl(publicOrigin(request), state));
    // Started on admin.adsbyshoaib.com, Pinterest returns to adsbyshoaib.com.
    const domain = process.env.NEXT_PUBLIC_AUTH_COOKIE_DOMAIN || undefined;
    res.cookies.set(PINTEREST_STATE_COOKIE, `${state}.${projectId}`, { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 600, ...(domain ? { domain } : {}) });
    return res;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Couldn't start the Pinterest sign-in.";
    const q = new URLSearchParams({ project: projectId, pinterest_error: message.slice(0, 300) });
    return NextResponse.redirect(new URL(`/dashboard/social?${q}`, publicOrigin(request)));
  }
}
