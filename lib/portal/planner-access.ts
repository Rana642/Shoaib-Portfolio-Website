import { effectiveFeatures, type PortalFeature, type PortalRole } from "./features";

/**
 * Who is changing the Planner: a signed-in portal user, or the same person
 * through the user MCP (group "planner"). Both get exactly their portal
 * features, worked out again on every call, so switching a feature off in the
 * portal takes it away from the MCP at once.
 */
export type PlannerActor = {
  clientId: string;
  features: PortalFeature[];
  /** null = every project of the client. */
  projectIds: string[] | null;
  email: string;
  via: "portal" | "mcp";
};

export const actorCan = (actor: PlannerActor, feature: PortalFeature) => actor.features.includes(feature);

export const actorSeesProject = (actor: PlannerActor, projectId: string) => actor.projectIds === null || actor.projectIds.includes(projectId);

/** How the person shows in Shoaib's activity report and emails. */
export const actorLabel = (actor: PlannerActor) => (actor.via === "mcp" ? `${actor.email} (via Claude/ChatGPT)` : actor.email);

export const NO_ACCOUNT = "This project has no connected account that can take this post, so it can't go out. Ask Ads by Shoaib to connect one first.";

/** Whether anything connected can take the file. Google Business takes photos only. */
export const canGoOut = (mediaKey: string, socialAccounts: number, hasGoogle: boolean) => socialAccounts > 0 || (hasGoogle && !/\.(mp4|mov)$/i.test(mediaKey));

export type PortalRow = { client_id: string; role: string | null; permissions: string[] | null; project_ids: string[] | null };

/**
 * The MCP user's Planner access: their portal membership (same email) with the
 * client's current features, limited to the projects granted on the MCP too.
 * No membership = nothing.
 */
export function mcpPlannerActor(email: string, row: PortalRow | null, clientFeatures: string[], mcpProjectIds: string[], clientProjectIds: string[]): PlannerActor | null {
  if (!row) return null;
  const role: PortalRole = row.role === "member" ? "member" : "owner";
  const portalProjects = role === "owner" ? null : (row.project_ids ?? null);
  const ofClient = new Set(clientProjectIds);
  const projectIds = mcpProjectIds.filter((id) => ofClient.has(id) && (portalProjects === null || portalProjects.includes(id)));
  return { clientId: row.client_id, features: effectiveFeatures(role, clientFeatures, row.permissions ?? []), projectIds, email: email.toLowerCase(), via: "mcp" };
}
