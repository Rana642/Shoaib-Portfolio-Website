import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/lib/dashboard/db";
import { GBP_SCOPES, discoverLocations, emailFromIdToken, exchangeCode, findLocation, getGbpConnection, saveConnection, type GbpLocation } from "@/lib/gbp";
import { publicOrigin } from "@/lib/public-origin";
import { can, canSeeProject, getPortalUser, type PortalContext } from "./auth";
import { PORTAL_GBP_STATE_COOKIE, projectFromState, refuseTakeover } from "./google-business-state";

/**
 * The client portal's own Google Business login ("Connect Google Business").
 * One per project, in gbp_connections like the dashboard's, marked with
 * portal_client_id. The dashboard's login manages every client's profile, so
 * its account and location list must never reach the portal: a project Shoaib
 * connected only ever shows the one location it posts to.
 */

export type PortalGbpState = {
  /** "client" = their own Google login; "shoaib" = connected from the dashboard. */
  by: "client" | "shoaib" | null;
  email: string | null;
  connectedAt: string | null;
  selected: { name: string; title: string; address: string | null } | null;
  /** To choose from; empty unless it's their own login. */
  locations: { name: string; title: string; address: string | null }[];
};

const shown = ({ name, title, address }: GbpLocation) => ({ name, title, address });

/** One of this person's own projects, or null. */
export async function portalProject(ctx: PortalContext, projectId: string): Promise<{ id: string; name: string } | null> {
  if (!canSeeProject(ctx, projectId)) return null;
  const { data, error } = await db.from("client_projects").select("id, name").eq("id", projectId).eq("client_id", ctx.clientId).maybeSingle();
  if (error) throw new Error("Couldn't check the business. Please try again.");
  return data as { id: string; name: string } | null;
}

async function isClientsOwn(ctx: PortalContext, projectId: string): Promise<boolean> {
  const { data, error } = await db.from("gbp_connections").select("portal_client_id").eq("project_id", projectId).maybeSingle();
  if (error) throw new Error("Couldn't load the Google connection. Please try again.");
  return data?.portal_client_id === ctx.clientId;
}

export async function portalGbpState(ctx: PortalContext, projectId: string): Promise<PortalGbpState> {
  const none: PortalGbpState = { by: null, email: null, connectedAt: null, selected: null, locations: [] };
  if (!(await portalProject(ctx, projectId))) return none;
  const [own, conn] = await Promise.all([isClientsOwn(ctx, projectId), getGbpConnection(projectId)]);
  if (!conn) return none;
  const loc = findLocation(conn);
  const selected = loc ? shown(loc) : null;
  if (!own) return selected ? { ...none, by: "shoaib", selected } : none;
  return { by: "client", email: conn.connected_email, connectedAt: conn.connected_at, selected, locations: conn.locations.map(shown) };
}

export async function selectPortalGbpLocation(ctx: PortalContext, projectId: string, location: string): Promise<void> {
  if (!(await portalProject(ctx, projectId)) || !(await isClientsOwn(ctx, projectId))) throw new Error("Connect Google first.");
  const conn = await getGbpConnection(projectId);
  if (!conn?.locations.some((l) => l.name === location)) throw new Error("That Business Profile isn't on your Google login.");
  const { error } = await db.from("gbp_connections").update({ selected_location: location }).eq("project_id", projectId).eq("portal_client_id", ctx.clientId);
  if (error) throw new Error("Couldn't save that. Please try again.");
}

/**
 * Forgets the client's login. Not revoked at Google: revoking ends every grant
 * that Google account gave this app (their other businesses, YouTube, backups).
 */
export async function disconnectPortalGbp(ctx: PortalContext, projectId: string): Promise<void> {
  if (!(await portalProject(ctx, projectId))) throw new Error("That business isn't yours.");
  const { error } = await db.from("gbp_connections").delete().eq("project_id", projectId).eq("portal_client_id", ctx.clientId);
  if (error) throw new Error("Couldn't remove the login. Please try again.");
}

const cookieDomain = () => process.env.NEXT_PUBLIC_AUTH_COOKIE_DOMAIN || undefined;

/** Google's answer, for a sign-in that started in the portal (/api/gbp/callback). */
export async function portalGbpCallback(request: Request, url: URL): Promise<NextResponse> {
  const back = (q: string) => {
    const res = NextResponse.redirect(new URL(`/portal/google-business?${q}`, publicOrigin(request)));
    const domain = cookieDomain();
    res.cookies.delete({ name: PORTAL_GBP_STATE_COOKIE, path: "/", ...(domain ? { domain } : {}) });
    return res;
  };
  const fail = (message: string) => back(`error=${encodeURIComponent(message.slice(0, 300))}`);

  const ctx = await getPortalUser();
  if (!ctx) return NextResponse.redirect(new URL("/portal/login", publicOrigin(request)));
  if (!can(ctx, "google_business")) return fail("Connecting Google Business isn't switched on for you.");
  const projectId = projectFromState(url.searchParams.get("state"), (request as NextRequest).cookies.get(PORTAL_GBP_STATE_COOKIE)?.value);
  if (!projectId) return fail("The sign-in link expired or didn't match. Please try Connect with Google again.");
  if (url.searchParams.get("error")) return fail("Google sign-in was cancelled.");
  const code = url.searchParams.get("code");
  if (!code) return fail("Google didn't send back a sign-in code. Please try again.");

  try {
    const project = await portalProject(ctx, projectId);
    if (!project) return fail("That business isn't yours.");
    const tokens = await exchangeCode(code, publicOrigin(request));
    // Google lets people untick a permission on its consent screen.
    if (!tokens.scope?.split(" ").includes(GBP_SCOPES[2])) return fail("The Business Profile permission wasn't ticked. Please connect again and leave it ticked.");
    if (!tokens.refresh_token) return fail("Google didn't give lasting access. Remove Socially Snap at myaccount.google.com/permissions, then connect again.");
    const [locations, current] = await Promise.all([discoverLocations(tokens.access_token), getGbpConnection(projectId)]);
    const refused = refuseTakeover(current ? findLocation(current) : null, locations);
    if (refused) return fail(refused);
    await saveConnection(projectId, tokens.refresh_token, emailFromIdToken(tokens.id_token), locations, project.name, ctx.clientId);
  } catch (error) {
    console.error("[portal] google business connect failed:", error);
    return fail("Google Business couldn't be connected. Please try again.");
  }
  return back("connected=1");
}
