import "server-only";
import { db } from "@/lib/dashboard/db";
import { decryptToken, encryptToken } from "@/lib/social-crypto";
import {
  exchangeForLongLivedUserToken,
  facebookMe,
  facebookTokenInfo,
  INSTAGRAM_SCOPES_NEEDED,
  listManagedPages,
  PAGE_SCOPES_NEEDED,
  revokeFacebookLogin,
  type DiscoveredPage,
} from "@/lib/social-fb";
import { canSeeProject, type PortalContext } from "./auth";
import { cameFromLogin, mayReplaceToken } from "./facebook-state";

/**
 * The client portal's own Facebook login ("Connect Facebook and Instagram"
 * feature, 2026-12-21). A client signs in with the Facebook profile that
 * manages their Pages; the login lives in portal_facebook_logins (one per
 * client) and each Page they add gets its own Page token. Everything here is
 * scoped to the signed-in client's projects, and Shoaib's own logins
 * (social_connections) are never offered to a client or changed.
 *
 * Until the Planner app has Advanced Access, Facebook only lets profiles with
 * a role on the app connect.
 */

export type PortalFacebookAccount = { id: string; projectId: string; projectName: string; platform: "facebook" | "instagram"; label: string };

export type PortalFacebookState = {
  login: { name: string; connectedAt: string; expiresAt: string | null } | null;
  accounts: PortalFacebookAccount[];
  projects: { id: string; name: string }[];
};

/** A Page the client may add, without its token. `onProjects`: the projects
 *  that already have it, and its Instagram when there is one. */
export type PortalPageChoice = { pageId: string; name: string; hasInstagram: boolean; onProjects: string[] };

type Login = { fb_user_id: string; fb_name: string; token_encrypted: string; token_expires_at: string | null; connected_at: string };
type Row = {
  id: string;
  project_id: string;
  platform: "facebook" | "instagram";
  label: string;
  external_id: string;
  access_token_encrypted: string;
  token_expires_at: string | null;
  fb_login_name: string | null;
};

async function clientProjects(clientId: string): Promise<{ id: string; name: string }[]> {
  const { data, error } = await db.from("client_projects").select("id, name").eq("client_id", clientId).order("sort_order");
  if (error) throw new Error(error.message);
  return (data ?? []) as { id: string; name: string }[];
}

const visibleProjects = async (ctx: PortalContext) => (await clientProjects(ctx.clientId)).filter((p) => canSeeProject(ctx, p.id));

async function loadLogin(clientId: string): Promise<Login | null> {
  const { data, error } = await db
    .from("portal_facebook_logins")
    .select("fb_user_id, fb_name, token_encrypted, token_expires_at, connected_at")
    .eq("client_id", clientId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data as Login | null;
}

async function accountRows(projectIds: string[]): Promise<Row[]> {
  if (!projectIds.length) return [];
  const { data, error } = await db
    .from("client_social_accounts")
    .select("id, project_id, platform, label, external_id, access_token_encrypted, token_expires_at, fb_login_name")
    .in("platform", ["facebook", "instagram"])
    .in("project_id", projectIds)
    .order("created_at");
  if (error) throw new Error(error.message);
  return (data ?? []) as Row[];
}

/** Holds a Page token. An Instagram with an expiry came through Instagram Login and has its own. */
const throughPage = (r: Row) => !(r.platform === "instagram" && r.token_expires_at);

export async function portalFacebookState(ctx: PortalContext): Promise<PortalFacebookState> {
  const projects = await visibleProjects(ctx);
  const [login, rows] = await Promise.all([loadLogin(ctx.clientId), accountRows(projects.map((p) => p.id))]);
  const nameOf = new Map(projects.map((p) => [p.id, p.name]));
  return {
    login: login && { name: login.fb_name, connectedAt: login.connected_at, expiresAt: login.token_expires_at },
    projects,
    accounts: rows.map((r) => ({ id: r.id, projectId: r.project_id, projectName: nameOf.get(r.project_id) ?? "", platform: r.platform, label: r.label })),
  };
}

/** Shoaib's own profiles reach every client's Pages, so they may never be a client's login. */
async function isDashboardProfile(fbUserId: string): Promise<boolean> {
  const { data, error } = await db.from("social_connections").select("id").eq("fb_user_id", fbUserId);
  if (error) throw new Error(error.message);
  return (data ?? []).length > 0;
}

/** After Facebook's consent screen: keep the client's login, and give a fresh
 *  token to accounts of theirs that came from it or stopped working. */
export async function connectPortalFacebook(clientId: string, shortLivedToken: string): Promise<void> {
  const { access_token: token, expires_in } = await exchangeForLongLivedUserToken(shortLivedToken);
  const [me, info] = await Promise.all([facebookMe(token), facebookTokenInfo(token)]);
  if (await isDashboardProfile(me.id)) {
    throw new Error("That Facebook profile can't be used here. Log out of Facebook in this browser, then connect with the profile that manages your own Pages.");
  }
  if (!info) throw new Error("Facebook didn't confirm the login. Please try again in a few minutes.");
  if (PAGE_SCOPES_NEEDED.some((s) => !info.scopes.includes(s))) {
    throw new Error("Facebook didn't give every permission the planner needs. Connect again and leave all of them switched on.");
  }

  const pages = await listManagedPages(token);
  const { error } = await db.from("portal_facebook_logins").upsert({
    client_id: clientId,
    fb_user_id: me.id,
    fb_name: me.name,
    token_encrypted: encryptToken(token),
    token_expires_at: expires_in ? new Date(Date.now() + expires_in * 1000).toISOString() : null,
    connected_at: new Date().toISOString(),
  });
  if (error) throw new Error(error.message);

  const igGranted = INSTAGRAM_SCOPES_NEEDED.every((s) => info.scopes.includes(s));
  const rows = (await accountRows((await clientProjects(clientId)).map((p) => p.id))).filter(throughPage);
  await Promise.all(
    rows.map(async (r) => {
      const page = pages.find((p) => (r.platform === "facebook" ? p.page_id === r.external_id : igGranted && p.instagram_business_account_id === r.external_id));
      if (!page || !mayReplaceToken(await facebookTokenInfo(decryptToken(r.access_token_encrypted)), me.id)) return;
      const updated = await db
        .from("client_social_accounts")
        .update({ access_token_encrypted: encryptToken(page.page_access_token), fb_login_name: me.name })
        .eq("id", r.id);
      if (updated.error) throw new Error(updated.error.message);
    })
  );
}

/** The Pages the client's login manages, their Instagram left out when the
 *  login didn't allow it. Holds tokens: never sent to the browser. */
async function loginPages(clientId: string): Promise<{ login: Login; pages: DiscoveredPage[] }> {
  const login = await loadLogin(clientId);
  if (!login) throw new Error("Connect Facebook first.");
  const token = decryptToken(login.token_encrypted);
  const [info, pages] = await Promise.all([facebookTokenInfo(token), listManagedPages(token)]);
  const igGranted = !info || INSTAGRAM_SCOPES_NEEDED.every((s) => info.scopes.includes(s));
  return { login, pages: igGranted ? pages : pages.map((p) => ({ ...p, instagram_business_account_id: null })) };
}

const has = (rows: Row[], projectId: string, platform: Row["platform"], externalId: string) =>
  rows.some((r) => r.project_id === projectId && r.platform === platform && r.external_id === externalId);

export async function discoverPortalFacebook(ctx: PortalContext): Promise<PortalPageChoice[]> {
  const projects = await visibleProjects(ctx);
  const [{ pages }, rows] = await Promise.all([loginPages(ctx.clientId), accountRows(projects.map((p) => p.id))]);
  return pages.map((p) => {
    const ig = p.instagram_business_account_id;
    return {
      pageId: p.page_id,
      name: p.name,
      hasInstagram: Boolean(ig),
      onProjects: projects.filter((x) => has(rows, x.id, "facebook", p.page_id) && (!ig || has(rows, x.id, "instagram", ig))).map((x) => x.id),
    };
  });
}

/** Puts the chosen Pages, with their linked Instagram, on the client's
 *  projects. The browser sends only ids: Pages and tokens are read again here,
 *  and each project is checked against the ones this person may use. */
export async function importPortalFacebook(ctx: PortalContext, picks: { pageId: string; projectId: string }[]): Promise<number> {
  if (!picks.length) return 0;
  const projectIds = (await visibleProjects(ctx)).map((p) => p.id);
  if (picks.some((p) => !projectIds.includes(p.projectId))) throw new Error("That business isn't one of yours.");
  const [{ login, pages }, rows] = await Promise.all([loginPages(ctx.clientId), accountRows(projectIds)]);

  // Keyed, so the same pick sent twice is added once.
  const inserts = new Map<string, Record<string, string>>();
  for (const { pageId, projectId } of picks) {
    const page = pages.find((p) => p.page_id === pageId);
    if (!page) throw new Error("Your Facebook login doesn't manage one of those Pages any more.");
    const add = (platform: Row["platform"], externalId: string, label: string) => {
      if (has(rows, projectId, platform, externalId)) return;
      inserts.set(`${projectId}|${platform}|${externalId}`, {
        project_id: projectId,
        platform,
        label,
        external_id: externalId,
        access_token_encrypted: encryptToken(page.page_access_token),
        fb_login_name: login.fb_name,
      });
    };
    add("facebook", pageId, page.name);
    if (page.instagram_business_account_id) add("instagram", page.instagram_business_account_id, `${page.name} (Instagram)`);
  }
  if (!inserts.size) return 0;
  const { error } = await db.from("client_social_accounts").insert([...inserts.values()]);
  if (error) throw new Error(error.message);
  return inserts.size;
}

/** Takes one Page or Instagram account off one of the client's projects. */
export async function removePortalFacebookAccount(ctx: PortalContext, accountId: string): Promise<void> {
  const rows = await accountRows((await visibleProjects(ctx)).map((p) => p.id));
  if (!rows.some((r) => r.id === accountId)) throw new Error("That account isn't one of yours.");
  const { error } = await db.from("client_social_accounts").delete().eq("id", accountId);
  if (error) throw new Error(error.message);
}

/** Removes the client's Facebook login and the accounts that came from it.
 *  Accounts connected through Shoaib's login stay and keep posting. */
export async function disconnectPortalFacebook(ctx: PortalContext): Promise<void> {
  const login = await loadLogin(ctx.clientId);
  if (!login) return;
  const from = { fbUserId: login.fb_user_id, name: login.fb_name };
  const rows = (await accountRows((await clientProjects(ctx.clientId)).map((p) => p.id))).filter(throughPage);
  const checked = await Promise.all(
    rows.map(async (r) => ({ id: r.id, mine: cameFromLogin(await facebookTokenInfo(decryptToken(r.access_token_encrypted)), r.fb_login_name, from) }))
  );
  const mine = checked.filter((c) => c.mine).map((c) => c.id);
  if (mine.length) {
    const removed = await db.from("client_social_accounts").delete().in("id", mine);
    if (removed.error) throw new Error(removed.error.message);
  }
  const { error } = await db.from("portal_facebook_logins").delete().eq("client_id", ctx.clientId);
  if (error) throw new Error(error.message);

  // Revoking takes the app off the whole profile, so not while the dashboard
  // or another client still uses that profile.
  const others = await db.from("portal_facebook_logins").select("client_id").eq("fb_user_id", login.fb_user_id);
  if (others.error || others.data.length || (await isDashboardProfile(login.fb_user_id).catch(() => true))) return;
  await revokeFacebookLogin(decryptToken(login.token_encrypted)).catch((e) => console.error("[portal] Facebook revoke failed:", e));
}
