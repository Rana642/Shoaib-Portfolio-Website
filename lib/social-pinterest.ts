import "server-only";
import { db } from "./dashboard/db";
import { getVaultCredential } from "./marketing-vault";
import { encryptToken, decryptToken } from "./social-crypto";
import type { ClientSocialAccount } from "./dashboard/types";

/**
 * Pinterest API v5: one OAuth login per project, picture Pins from the
 * Planner. App id/secret are in the API Vault as service "pinterest".
 *
 * Trial access may not create Pins in production, so every call goes to the
 * API Sandbox (Pins visible only to their creator) until that vault entry
 * has `mode` = "live". Sandbox and live tokens don't work on each other's
 * host: after switching, each account is connected again.
 *
 * Pinterest's rules: the user picks each Pin. So Pinterest is opt-in per post
 * (OPT_IN_PLATFORMS in lib/planner-rules.ts), never part of "everywhere".
 */

export const PINTEREST_CALLBACK = "/api/social/pinterest-callback";
export const PINTEREST_STATE_COOKIE = "pinterest_state";
const SCOPES = "boards:read,boards:write,pins:read,pins:write,user_accounts:read";

async function app() {
  const cred = await getVaultCredential("pinterest").catch(() => ({}) as Record<string, string>);
  if (!cred.client_id || !cred.client_secret) throw new Error("Add the Pinterest app's client_id and client_secret to the API Vault as service 'pinterest'.");
  const live = cred.mode?.trim().toLowerCase() === "live";
  return {
    clientId: cred.client_id.trim(),
    clientSecret: cred.client_secret.trim(),
    base: live ? "https://api.pinterest.com/v5" : "https://api-sandbox.pinterest.com/v5",
  };
}

export async function pinterestAuthorizeUrl(origin: string, state: string): Promise<string> {
  const { clientId } = await app();
  const u = new URL("https://www.pinterest.com/oauth/");
  u.searchParams.set("client_id", clientId);
  u.searchParams.set("redirect_uri", origin + PINTEREST_CALLBACK);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", SCOPES);
  u.searchParams.set("state", state);
  return u.toString();
}

type Tokens = { access_token: string; refresh_token?: string; expires_in: number };

async function tokenRequest(body: Record<string, string>): Promise<Tokens> {
  const { clientId, clientSecret, base } = await app();
  const res = await fetch(`${base}/oauth/token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(body),
    cache: "no-store",
  });
  const tok = (await res.json().catch(() => ({}))) as Partial<Tokens> & { message?: string };
  if (!res.ok || !tok.access_token || !tok.expires_in) throw new Error(`Pinterest sign-in failed (HTTP ${res.status}): ${tok.message ?? "no token returned"}`);
  return { access_token: tok.access_token, refresh_token: tok.refresh_token, expires_in: tok.expires_in };
}

async function api<T>(token: string, path: string, init: RequestInit = {}): Promise<T> {
  const { base } = await app();
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    cache: "no-store",
  });
  const body = (await res.json().catch(() => ({}))) as T & { message?: string };
  if (!res.ok) throw new Error(`Pinterest API error (HTTP ${res.status}): ${body.message ?? ""}`.slice(0, 400));
  return body;
}

const tokenFields = (t: Tokens) => ({
  access_token_encrypted: encryptToken(t.access_token),
  ...(t.refresh_token ? { refresh_token_encrypted: encryptToken(t.refresh_token) } : {}),
  token_expires_at: new Date(Date.now() + t.expires_in * 1000).toISOString(),
});

/** Code → tokens → whose account → saved on the project. Returns its name. */
export async function connectPinterest(projectId: string, code: string, origin: string): Promise<string> {
  const tokens = await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: origin + PINTEREST_CALLBACK });
  const me = await api<{ id?: string; username?: string }>(tokens.access_token, "/user_account");
  const externalId = me.id ?? me.username;
  if (!externalId) throw new Error("Pinterest didn't say whose account this is.");
  const label = me.username ? `@${me.username}` : "Pinterest account";

  const { data: existing, error: findError } = await db
    .from("client_social_accounts")
    .select("id")
    .eq("project_id", projectId)
    .eq("platform", "pinterest")
    .eq("external_id", externalId)
    .maybeSingle();
  if (findError) throw new Error(findError.message);
  const fields = { label, is_active: true, ...tokenFields(tokens) };
  const { error } = existing
    ? await db.from("client_social_accounts").update(fields).eq("id", existing.id)
    : await db.from("client_social_accounts").insert({ project_id: projectId, platform: "pinterest", external_id: externalId, ...fields });
  if (error) throw new Error(error.message);
  return label;
}

// Access tokens last 30 days, refresh tokens 60: renew in the last week.
const REFRESH_MARGIN_MS = 7 * 86_400_000;

async function freshToken(account: ClientSocialAccount): Promise<string> {
  const left = account.token_expires_at ? new Date(account.token_expires_at).getTime() - Date.now() : 0;
  if (left > REFRESH_MARGIN_MS || (left > 0 && !account.refresh_token_encrypted)) return decryptToken(account.access_token_encrypted);
  if (!account.refresh_token_encrypted) throw new Error(`The Pinterest login for ${account.label} has expired. Connect it again in Integrations.`);
  let tokens: Tokens;
  try {
    tokens = await tokenRequest({ grant_type: "refresh_token", refresh_token: decryptToken(account.refresh_token_encrypted) });
  } catch (error) {
    if (left > 0) return decryptToken(account.access_token_encrypted); // still valid, try again next time
    throw error;
  }
  const { error } = await db.from("client_social_accounts").update(tokenFields(tokens)).eq("id", account.id);
  if (error) throw new Error(error.message);
  return tokens.access_token;
}

export type PinterestBoard = { id: string; name: string };

async function accountById(id: string): Promise<ClientSocialAccount> {
  const { data, error } = await db.from("client_social_accounts").select("*").eq("id", id).eq("platform", "pinterest").maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("That Pinterest account is no longer connected.");
  return data as ClientSocialAccount;
}

export async function listPinterestBoards(accountId: string): Promise<PinterestBoard[]> {
  const token = await freshToken(await accountById(accountId));
  const boards: PinterestBoard[] = [];
  let bookmark: string | null = null;
  // The sandbox can return empty pages with a bookmark, so follow it either way.
  for (let page = 0; page < 10; page++) {
    const q = new URLSearchParams({ page_size: "100", ...(bookmark ? { bookmark } : {}) });
    const res: { items?: PinterestBoard[]; bookmark?: string | null } = await api(token, `/boards?${q}`);
    boards.push(...(res.items ?? []).map((b) => ({ id: b.id, name: b.name })));
    bookmark = res.bookmark ?? null;
    if (!bookmark) break;
  }
  return boards;
}

export async function createPinterestBoard(accountId: string, name: string): Promise<PinterestBoard> {
  const token = await freshToken(await accountById(accountId));
  const b = await api<PinterestBoard>(token, "/boards", { method: "POST", body: JSON.stringify({ name }) });
  return { id: b.id, name: b.name };
}

/** Which board the account's Pins go to, and the link they carry. */
export async function savePinterestSettings(accountId: string, board: PinterestBoard, link: string | null) {
  const { error } = await db
    .from("client_social_accounts")
    .update({ pinterest_board_id: board.id, pinterest_board_name: board.name, pinterest_link: link })
    .eq("id", accountId)
    .eq("platform", "pinterest");
  if (error) throw new Error(error.message);
}

const cut = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1).replace(/\s+\S*$/, "")}…`);

/** One picture Pin: the caption's first line is its title. */
export async function postPinterestPin(account: ClientSocialAccount, imageUrl: string, caption: string): Promise<{ post_id: string }> {
  if (!account.pinterest_board_id) throw new Error(`Choose a Pinterest board for ${account.label} in Integrations first.`);
  const text = caption.trim();
  const title = text.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  const pin = await api<{ id?: string }>(await freshToken(account), "/pins", {
    method: "POST",
    body: JSON.stringify({
      board_id: account.pinterest_board_id,
      ...(title ? { title: cut(title, 100) } : {}),
      ...(text ? { description: cut(text, 800) } : {}),
      ...(account.pinterest_link ? { link: account.pinterest_link } : {}),
      media_source: { source_type: "image_url", url: imageUrl },
    }),
  });
  if (!pin.id) throw new Error("Pinterest didn't return a Pin id.");
  return { post_id: pin.id };
}
