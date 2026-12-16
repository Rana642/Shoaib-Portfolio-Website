import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { getSessionUser, type SessionUser } from "@/lib/dashboard/auth";
import { portalClientId } from "@/lib/dashboard/roles";
import { lookupClientFeatures, lookupPortalMember } from "@/lib/dashboard/portal-users";
import { portalLoginPath } from "./login-reason";
import { effectiveFeatures, type PortalFeature, type PortalRole } from "./features";

export type PortalContext = {
  user: SessionUser;
  clientId: string;
  memberId: string;
  role: PortalRole;
  /** What they can do right now (see lib/portal/features.ts). */
  features: PortalFeature[];
  /** null = every project of the client (Owners always). */
  projectIds: string[] | null;
};

type PortalSession =
  | { state: "ok"; ctx: PortalContext }
  /** No usable session. */
  | { state: "signed-out" }
  /** A valid login whose membership was removed. */
  | { state: "no-access" }
  /** The database didn't answer, so nobody knows yet. */
  | { state: "unavailable" };

const getPortalSession = cache(async (): Promise<PortalSession> => {
  const user = await getSessionUser("portal");
  const clientId = portalClientId(user);
  if (!user || !clientId) return { state: "signed-out" };

  const [member, clientFeatures] = await Promise.all([lookupPortalMember(user.id), lookupClientFeatures(clientId)]);
  if (member.failed || clientFeatures.failed) return { state: "unavailable" };
  if (!member.value) return { state: "no-access" };
  const { id, role, permissions, projectIds } = member.value;
  return {
    state: "ok",
    ctx: {
      user,
      clientId,
      memberId: id,
      role,
      features: effectiveFeatures(role, clientFeatures.value, permissions),
      projectIds: role === "owner" ? null : projectIds,
    },
  };
});

/**
 * The signed-in client-portal user, their client, and what they may do —
 * or null. Every portal page and action scopes its queries to `clientId`
 * and checks `features` / `projectIds` from here, never anything sent by
 * the browser. A login without a membership row gets nothing.
 */
export const getPortalUser = cache(async (): Promise<PortalContext | null> => {
  const session = await getPortalSession();
  return session.state === "ok" ? session.ctx : null;
});

/**
 * For portal pages/actions: the portal user, or off to the portal login.
 * proxy.ts only reads the session's role, so it sends a signed-in client from
 * the login page back to the portal. Redirecting there without a reason (as a
 * failed membership lookup once did) bounced the browser between the two
 * forever: a database that didn't answer is an error page (app/portal/error.tsx),
 * and every redirect carries a reason that tells the proxy to show the form.
 */
export async function requirePortalUser(): Promise<PortalContext> {
  const session = await getPortalSession();
  if (session.state === "unavailable") throw new Error("Client portal: the database didn't answer the membership lookup.");
  if (session.state !== "ok") redirect(portalLoginPath(session.state));
  return session.ctx;
}

export function can(ctx: PortalContext, feature: PortalFeature): boolean {
  return ctx.features.includes(feature);
}

/** Whether a project (null = the client's general, project-less items) is
 *  within someone's reach. Project-limited members never see "general". */
export function canSeeProject(ctx: PortalContext, projectId: string | null): boolean {
  if (ctx.projectIds === null) return true;
  return projectId !== null && ctx.projectIds.includes(projectId);
}

/** A portal page that needs a feature: without it, back to portal home. */
export async function requirePortalFeature(feature: PortalFeature): Promise<PortalContext> {
  const ctx = await requirePortalUser();
  if (!can(ctx, feature)) redirect("/portal");
  return ctx;
}
