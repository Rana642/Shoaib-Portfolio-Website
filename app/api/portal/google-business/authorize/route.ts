import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { authorizeUrl } from "@/lib/gbp";
import { can, getPortalUser } from "@/lib/portal/auth";
import { activeProject } from "@/lib/portal/active-project";
import { portalProject } from "@/lib/portal/google-business";
import { PORTAL_GBP_STATE_COOKIE, newPortalGbpState } from "@/lib/portal/google-business-state";
import { publicOrigin } from "@/lib/public-origin";

/** The client portal's "Connect with Google": the dashboard's OAuth client and
 *  callback (/api/gbp/callback), told apart by its state. */
export async function GET(request: Request) {
  const ctx = await getPortalUser();
  if (!ctx) return NextResponse.redirect(new URL("/portal/login", publicOrigin(request)));
  if (!can(ctx, "google_business")) return NextResponse.redirect(new URL("/portal", publicOrigin(request)));
  try {
    const projectId = new URL(request.url).searchParams.get("project") ?? (await activeProject(ctx)).active?.id ?? "";
    const project = /^[0-9a-f-]{36}$/.test(projectId) ? await portalProject(ctx, projectId) : null;
    if (!project) throw new Error("Choose a business first.");
    const { state, cookie } = newPortalGbpState(randomBytes(16).toString("hex"), project.id);
    const res = NextResponse.redirect(await authorizeUrl(publicOrigin(request), state, { client: true }));
    // The portal and the public callback host share this cookie domain.
    const domain = process.env.NEXT_PUBLIC_AUTH_COOKIE_DOMAIN || undefined;
    res.cookies.set(PORTAL_GBP_STATE_COOKIE, cookie, { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 600, ...(domain ? { domain } : {}) });
    return res;
  } catch (error) {
    console.error("[portal] google business sign-in couldn't start:", error);
    return NextResponse.redirect(new URL(`/portal/google-business?error=${encodeURIComponent("The Google sign-in couldn't start. Please try again.")}`, publicOrigin(request)));
  }
}
