import "server-only";
import { after } from "next/server";
import { db } from "@/lib/dashboard/db";
import { decryptToken, encryptToken } from "@/lib/social-crypto";
import { listManagedOrganizations, revokeLinkedInCompanyToken, type DiscoveredOrganization } from "@/lib/social-linkedin";
import { canSeeProject, type PortalContext } from "./auth";

/**
 * The client portal's own LinkedIn login ("Connect LinkedIn Pages" feature,
 * 2026-12-05). A client signs in with the LinkedIn member that administers
 * their Company Pages; the token lives in portal_linkedin_logins (one per
 * client) and is copied onto the Pages they import, exactly like Shoaib's
 * login in social_connections row 1. Everything here is scoped to the
 * signed-in client's projects: it never reads or changes another client's
 * rows, and never touches Shoaib's own login.
 */

const ORG_PREFIX = "urn:li:organization:";

export type PortalLinkedInPage = { id: string; projectId: string; projectName: string; label: string; urn: string };

export type PortalLinkedInState = {
  connected: boolean;
  connectedAt: string | null;
  expiresAt: string | null;
  pages: PortalLinkedInPage[];
  projects: { id: string; name: string }[];
};

async function visibleProjects(ctx: PortalContext): Promise<{ id: string; name: string }[]> {
  const { data, error } = await db.from("client_projects").select("id, name").eq("client_id", ctx.clientId).order("sort_order");
  if (error) throw new Error(error.message);
  return (data ?? []).map((p) => ({ id: p.id as string, name: p.name as string })).filter((p) => canSeeProject(ctx, p.id));
}

async function allProjectIds(clientId: string): Promise<string[]> {
  const { data, error } = await db.from("client_projects").select("id").eq("client_id", clientId);
  if (error) throw new Error(error.message);
  return (data ?? []).map((p) => p.id as string);
}

async function loadLogin(clientId: string) {
  const { data, error } = await db
    .from("portal_linkedin_logins")
    .select("token_encrypted, token_expires_at, connected_at")
    .eq("client_id", clientId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data as { token_encrypted: string; token_expires_at: string | null; connected_at: string } | null;
}

/** Company Pages already on the client's projects, by URN → name, so no
 *  LinkedIn quota is spent looking their names up again. */
async function knownNames(projectIds: string[]): Promise<Map<string, string>> {
  if (projectIds.length === 0) return new Map();
  const { data } = await db
    .from("client_social_accounts")
    .select("external_id, label")
    .eq("platform", "linkedin")
    .like("external_id", `${ORG_PREFIX}%`)
    .in("project_id", projectIds);
  return new Map((data ?? []).map((r) => [r.external_id as string, r.label as string]));
}

export async function portalLinkedInState(ctx: PortalContext): Promise<PortalLinkedInState> {
  const projects = await visibleProjects(ctx);
  const [login, rows] = await Promise.all([
    loadLogin(ctx.clientId),
    projects.length
      ? db
          .from("client_social_accounts")
          .select("id, project_id, label, external_id")
          .eq("platform", "linkedin")
          .like("external_id", `${ORG_PREFIX}%`)
          .in(
            "project_id",
            projects.map((p) => p.id)
          )
          .order("created_at")
      : Promise.resolve({ data: [] as { id: string; project_id: string; label: string; external_id: string }[], error: null }),
  ]);
  if (rows.error) throw new Error(rows.error.message);
  const nameOf = new Map(projects.map((p) => [p.id, p.name]));
  return {
    connected: Boolean(login),
    connectedAt: login?.connected_at ?? null,
    expiresAt: login?.token_expires_at ?? null,
    projects,
    pages: (rows.data ?? []).map((r) => ({
      id: r.id as string,
      projectId: r.project_id as string,
      projectName: nameOf.get(r.project_id as string) ?? "",
      label: r.label as string,
      urn: r.external_id as string,
    })),
  };
}

/** After LinkedIn's consent screen: keep the client's token, and refresh it
 *  on the Pages of THEIR projects that this member administers. */
export async function connectPortalLinkedIn(clientId: string, memberToken: string, expiresIn: number | null): Promise<void> {
  const projectIds = await allProjectIds(clientId);
  const orgs = await listManagedOrganizations(memberToken, undefined, { withNames: false });
  const encrypted = encryptToken(memberToken);
  const expiresAt = expiresIn ? new Date(Date.now() + expiresIn * 1000).toISOString() : null;
  const saved = await db
    .from("portal_linkedin_logins")
    .upsert({ client_id: clientId, token_encrypted: encrypted, token_expires_at: expiresAt, connected_at: new Date().toISOString() });
  if (saved.error) throw new Error(saved.error.message);
  const admined = orgs.map((o) => o.organization_urn);
  if (admined.length && projectIds.length) {
    const updated = await db
      .from("client_social_accounts")
      .update({ access_token_encrypted: encrypted, token_expires_at: expiresAt })
      .eq("platform", "linkedin")
      .in("external_id", admined)
      .in("project_id", projectIds);
    if (updated.error) throw new Error(updated.error.message);
  }
}

export type PortalOrgChoice = DiscoveredOrganization & { onProjects: string[] };

/** The Company Pages the client's LinkedIn member administers, and which of
 *  their projects each is already on. */
export async function discoverPortalLinkedIn(ctx: PortalContext): Promise<PortalOrgChoice[]> {
  const login = await loadLogin(ctx.clientId);
  if (!login) throw new Error("Connect LinkedIn first.");
  const state = await portalLinkedInState(ctx);
  const orgs = await listManagedOrganizations(decryptToken(login.token_encrypted), await knownNames(await allProjectIds(ctx.clientId)));
  return orgs.map((o) => ({
    ...o,
    onProjects: state.pages.filter((p) => p.urn === o.organization_urn).map((p) => p.projectId),
  }));
}

/** Puts the chosen Company Pages on the client's projects. Each URN is
 *  checked again against the Pages this login administers, and each project
 *  against the ones this person may use. */
export async function importPortalLinkedIn(ctx: PortalContext, picks: { urn: string; name: string; projectId: string }[]): Promise<number> {
  if (picks.length === 0) return 0;
  const login = await loadLogin(ctx.clientId);
  if (!login) throw new Error("Connect LinkedIn first.");
  const projects = new Set((await visibleProjects(ctx)).map((p) => p.id));
  if (picks.some((p) => !projects.has(p.projectId))) throw new Error("That business isn't one of yours.");

  const names = new Map(picks.map((p) => [p.urn, p.name.trim().slice(0, 200) || p.urn]));
  const admined = new Set((await listManagedOrganizations(decryptToken(login.token_encrypted), names, { withNames: false })).map((o) => o.organization_urn));
  if (picks.some((p) => !admined.has(p.urn))) throw new Error("Your LinkedIn login isn't an admin of one of those Pages any more.");

  const { data: existing, error: existingErr } = await db
    .from("client_social_accounts")
    .select("project_id, external_id")
    .eq("platform", "linkedin")
    .in(
      "project_id",
      [...projects]
    );
  if (existingErr) throw new Error(existingErr.message);
  const have = new Set((existing ?? []).map((r) => `${r.project_id}|${r.external_id}`));

  const rows = picks
    .filter((p) => !have.has(`${p.projectId}|${p.urn}`))
    .map((p) => ({
      project_id: p.projectId,
      platform: "linkedin" as const,
      label: names.get(p.urn) ?? p.urn,
      external_id: p.urn,
      access_token_encrypted: login.token_encrypted,
      token_expires_at: login.token_expires_at,
    }));
  if (rows.length === 0) return 0;
  const { error } = await db.from("client_social_accounts").insert(rows);
  if (error) throw new Error(error.message);
  return rows.length;
}

/** Takes one Company Page off one of the client's projects. */
export async function removePortalLinkedInPage(ctx: PortalContext, accountId: string): Promise<void> {
  const { data, error } = await db
    .from("client_social_accounts")
    .select("id, platform, project_id, client_projects!inner(client_id)")
    .eq("id", accountId)
    .eq("client_projects.client_id", ctx.clientId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data || data.platform !== "linkedin" || !canSeeProject(ctx, data.project_id as string)) throw new Error("That Page isn't one of yours.");
  const removed = await db.from("client_social_accounts").delete().eq("id", accountId);
  if (removed.error) throw new Error(removed.error.message);
}

/** Removes the client's LinkedIn login: revoked at LinkedIn, deleted here.
 *  Their Pages stay listed but stop posting until they connect again. */
export async function disconnectPortalLinkedIn(ctx: PortalContext): Promise<void> {
  const login = await loadLogin(ctx.clientId);
  if (!login) return;
  const removed = await db.from("portal_linkedin_logins").delete().eq("client_id", ctx.clientId);
  if (removed.error) throw new Error(removed.error.message);
  // Revoked at LinkedIn after the reply, so the screen doesn't wait on it.
  // LinkedIn hands the same member the same token on every login to this
  // app, so a portal login by someone who also runs the dashboard's
  // LinkedIn login holds the dashboard's token: revoking it would cut every
  // dashboard Company Page off (2026-12-09). Such a token is only forgotten here.
  const revoke = async () => {
    const token = decryptToken(login.token_encrypted);
    if (await linkedInTokenUsedElsewhere(token)) return;
    await revokeLinkedInCompanyToken(token);
  };
  const revokeQuietly = () => revoke().catch(() => undefined);
  try {
    after(revokeQuietly);
  } catch {
    await revokeQuietly(); // outside a request (scripts)
  }
}

/** Whether the dashboard's LinkedIn login, a dashboard Company Page or
 *  another portal login still holds this token. */
async function linkedInTokenUsedElsewhere(token: string): Promise<boolean> {
  const [conn, pages, portal] = await Promise.all([
    db.from("social_connections").select("li_user_token_encrypted").eq("id", 1).maybeSingle(),
    db.from("client_social_accounts").select("access_token_encrypted").eq("platform", "linkedin"),
    db.from("portal_linkedin_logins").select("token_encrypted"),
  ]);
  if (conn.error || pages.error || portal.error) return true; // unsure: never revoke
  const held = [
    conn.data?.li_user_token_encrypted,
    ...(pages.data ?? []).map((r) => r.access_token_encrypted),
    ...(portal.data ?? []).map((r) => r.token_encrypted),
  ];
  return held.some((enc) => {
    if (!enc) return false;
    try {
      return decryptToken(enc) === token;
    } catch {
      return false;
    }
  });
}
