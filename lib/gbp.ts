import "server-only";
import { db } from "./dashboard/db";
import { getVaultCredential } from "./marketing-vault";
import { decryptToken, encryptToken } from "./social-crypto";

/**
 * Google Business Profile, per client project. The OAuth client lives in
 * the "Socially Snap" Google Cloud project (875327223530) — that's the one
 * Google allowlisted for the GBP API (300 QPM, approved 2026-09-29), so its
 * consent screen shows "Socially Snap". Its client_id / client_secret sit in
 * the API Vault as service "gmb". Each project's own grant (a refresh
 * token) is stored AES-256-GCM encrypted in gbp_connections, the same way
 * Meta Ads connections are.
 */

export const GBP_SCOPES = ["openid", "email", "https://www.googleapis.com/auth/business.manage"];
export const GBP_CALLBACK_PATH = "/api/gbp/callback";

export type GbpLocation = {
  /** "accounts/123" — the v4 reviews API needs the account in the path. */
  account: string;
  /** "locations/456" */
  name: string;
  title: string;
  address: string | null;
};

export type GbpConnection = {
  id: string;
  project_id: string;
  connected_email: string | null;
  locations: GbpLocation[];
  selected_location: string | null;
  connected_at: string;
};

export type GbpReview = {
  reviewId: string;
  name: string;
  reviewer: { displayName?: string; profilePhotoUrl?: string; isAnonymous?: boolean };
  starRating: "ONE" | "TWO" | "THREE" | "FOUR" | "FIVE" | "STAR_RATING_UNSPECIFIED";
  comment?: string;
  createTime: string;
  updateTime: string;
  reviewReply?: { comment: string; updateTime: string };
};

export const STARS: Record<GbpReview["starRating"], number> = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5, STAR_RATING_UNSPECIFIED: 0 };

export async function appCredentials() {
  const cred = await getVaultCredential("gmb");
  if (!cred.client_id || !cred.client_secret) throw new Error("The 'gmb' credential in the API Vault needs client_id and client_secret (Socially Snap OAuth client).");
  return { clientId: cred.client_id, clientSecret: cred.client_secret };
}

/** `client` = from the client portal: they choose the Google account, and only this permission is asked for. */
export async function authorizeUrl(origin: string, state: string, { client = false }: { client?: boolean } = {}): Promise<string> {
  const { clientId } = await appCredentials();
  const u = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  u.searchParams.set("client_id", clientId);
  u.searchParams.set("redirect_uri", origin + GBP_CALLBACK_PATH);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", GBP_SCOPES.join(" "));
  // offline + consent: always hand back a refresh token, even on a reconnect.
  u.searchParams.set("access_type", "offline");
  u.searchParams.set("prompt", client ? "consent select_account" : "consent");
  if (!client) u.searchParams.set("include_granted_scopes", "true");
  u.searchParams.set("state", state);
  return u.toString();
}

type TokenResponse = { access_token: string; refresh_token?: string; id_token?: string; scope?: string; error?: string; error_description?: string };

async function tokenRequest(params: Record<string, string>): Promise<TokenResponse> {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
    cache: "no-store",
  });
  const json = (await res.json()) as TokenResponse;
  if (!res.ok || json.error) throw new Error(`Google sign-in failed: ${json.error_description || json.error || res.status}`);
  return json;
}

export async function exchangeCode(code: string, origin: string) {
  const { clientId, clientSecret } = await appCredentials();
  return tokenRequest({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: origin + GBP_CALLBACK_PATH, grant_type: "authorization_code" });
}

export async function refreshAccessToken(refreshToken: string): Promise<string> {
  const { clientId, clientSecret } = await appCredentials();
  const json = await tokenRequest({ refresh_token: refreshToken, client_id: clientId, client_secret: clientSecret, grant_type: "refresh_token" });
  return json.access_token;
}

/** The email on the id_token (signed by Google, received straight from its
 *  token endpoint over TLS — only used as a display label). */
export function emailFromIdToken(idToken?: string): string | null {
  if (!idToken) return null;
  try {
    const payload = JSON.parse(Buffer.from(idToken.split(".")[1], "base64url").toString("utf8"));
    return typeof payload.email === "string" ? payload.email : null;
  } catch {
    return null;
  }
}

async function gapi<T>(token: string, url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init.headers ?? {}) },
    cache: "no-store",
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : {};
  if (!res.ok) throw new Error(json?.error?.message || `Google Business Profile API error (HTTP ${res.status})`);
  return json as T;
}

/** Every account the person can manage, and every location in them. */
export async function discoverLocations(token: string): Promise<GbpLocation[]> {
  const accounts: { name: string }[] = [];
  let pageToken = "";
  do {
    const u = new URL("https://mybusinessaccountmanagement.googleapis.com/v1/accounts");
    u.searchParams.set("pageSize", "20");
    if (pageToken) u.searchParams.set("pageToken", pageToken);
    const res = await gapi<{ accounts?: { name: string }[]; nextPageToken?: string }>(token, u.toString());
    accounts.push(...(res.accounts ?? []));
    pageToken = res.nextPageToken ?? "";
  } while (pageToken);

  const locations: GbpLocation[] = [];
  for (const account of accounts) {
    let lp = "";
    do {
      const u = new URL(`https://mybusinessbusinessinformation.googleapis.com/v1/${account.name}/locations`);
      u.searchParams.set("readMask", "name,title,storefrontAddress");
      u.searchParams.set("pageSize", "100");
      if (lp) u.searchParams.set("pageToken", lp);
      const res = await gapi<{
        locations?: { name: string; title?: string; storefrontAddress?: { addressLines?: string[]; locality?: string } }[];
        nextPageToken?: string;
      }>(token, u.toString());
      for (const l of res.locations ?? []) {
        const a = l.storefrontAddress;
        const address = a ? [...(a.addressLines ?? []), a.locality].filter(Boolean).join(", ") || null : null;
        locations.push({ account: account.name, name: l.name, title: l.title ?? l.name, address });
      }
      lp = res.nextPageToken ?? "";
    } while (lp);
  }
  return locations;
}

export async function saveConnection(projectId: string, refreshToken: string, email: string | null, locations: GbpLocation[], projectName?: string, portalClientId: string | null = null) {
  const { data: existing } = await db.from("gbp_connections").select("selected_location").eq("project_id", projectId).maybeSingle();
  const keep = existing?.selected_location && locations.some((l) => l.name === existing.selected_location);
  const { error } = await db.from("gbp_connections").upsert(
    {
      project_id: projectId,
      refresh_token_enc: encryptToken(refreshToken),
      connected_email: email,
      locations,
      selected_location: keep ? existing!.selected_location : locations.length === 1 ? locations[0].name : (projectName ? matchLocation(locations, projectName)?.name ?? null : null),
      portal_client_id: portalClientId,
      connected_at: new Date().toISOString(),
    },
    { onConflict: "project_id" }
  );
  if (error) throw new Error(error.message);
}

export async function getGbpConnection(projectId: string): Promise<GbpConnection | null> {
  const { data } = await db
    .from("gbp_connections")
    .select("id, project_id, connected_email, locations, selected_location, connected_at")
    .eq("project_id", projectId)
    .maybeSingle();
  return (data as GbpConnection | null) ?? null;
}

export async function gbpAccessToken(projectId: string): Promise<string> {
  const { data } = await db.from("gbp_connections").select("refresh_token_enc").eq("project_id", projectId).maybeSingle();
  if (!data?.refresh_token_enc) throw new Error("This project isn't connected to Google Business Profile.");
  return refreshAccessToken(decryptToken(data.refresh_token_enc as string));
}

/** One location of a connected project, checked against what was granted. */
export function findLocation(conn: GbpConnection, locationName?: string | null): GbpLocation | null {
  const want = locationName ?? conn.selected_location;
  return conn.locations.find((l) => l.name === want) ?? null;
}

const v4 = (loc: GbpLocation) => `https://mybusiness.googleapis.com/v4/${loc.account}/${loc.name}`;

export async function listReviews(token: string, loc: GbpLocation, pageToken?: string) {
  const u = new URL(`${v4(loc)}/reviews`);
  u.searchParams.set("pageSize", "50");
  u.searchParams.set("orderBy", "updateTime desc");
  if (pageToken) u.searchParams.set("pageToken", pageToken);
  const res = await gapi<{ reviews?: GbpReview[]; averageRating?: number; totalReviewCount?: number; nextPageToken?: string }>(token, u.toString());
  return { reviews: res.reviews ?? [], averageRating: res.averageRating ?? null, total: res.totalReviewCount ?? 0, nextPageToken: res.nextPageToken ?? null };
}

const REVIEW_ID = /^[A-Za-z0-9_-]{1,200}$/;

/** One review as it is now, or null when it's gone (deleted or hidden). */
export async function getReview(token: string, loc: GbpLocation, reviewId: string): Promise<GbpReview | null> {
  if (!REVIEW_ID.test(reviewId)) throw new Error("Invalid review id.");
  try {
    return await gapi<GbpReview>(token, `${v4(loc)}/reviews/${reviewId}`);
  } catch (error) {
    if (error instanceof Error && /not found|404/i.test(error.message)) return null;
    throw error;
  }
}

// ── Google-friendly pacing (standing rule, Shoaib 2026-09-30) ─────────
// Replies, posts and edits never go out in bulk. Every write to Google
// Business Profile — from the dashboard, the MCP tools or anything added
// later — must go through paceGbpWrite(), which enforces a minimum gap
// between any two writes (across all projects: it's one Google account)
// and a daily cap per location. Never bypass or loosen this to "catch up".

export const GBP_MIN_GAP_SECONDS = 300;
// 20 → 25 on 2026-10-09 (Shoaib, after research): Google publishes no daily
// reply/post limit; the API's own ceiling is 10 edits per minute per profile.
export const GBP_DAILY_CAP_PER_LOCATION = 25;

/** Reserves a write slot or throws a plain-language "wait" error. Reserve
 *  first, then check, so two requests arriving together can't both pass. */
export async function reserveGbpWrite(location: string, kind: string): Promise<string> {
  const { data: slot, error } = await db.from("gbp_write_log").insert({ location, kind }).select("id, created_at").single();
  if (error || !slot) throw new Error("Couldn't check the Google-friendly pace — try again in a minute.");
  const release = () => db.from("gbp_write_log").delete().eq("id", slot.id);

  const since = new Date(new Date(slot.created_at as string).getTime() - GBP_MIN_GAP_SECONDS * 1000).toISOString();
  const { data: recent } = await db
    .from("gbp_write_log")
    .select("id, created_at")
    .gte("created_at", since)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true });
  const first = (recent ?? [])[0] as { id: string; created_at: string } | undefined;
  if (first && first.id !== slot.id) {
    await release();
    const wait = Math.max(1, Math.ceil(GBP_MIN_GAP_SECONDS - (Date.now() - new Date(first.created_at).getTime()) / 1000));
    throw new Error(`Google-friendly pace: one reply/post at a time, at least ${GBP_MIN_GAP_SECONDS / 60} minutes apart. Try again in ${wait} seconds.`);
  }

  const dayStart = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const { count } = await db.from("gbp_write_log").select("id", { count: "exact", head: true }).eq("location", location).gte("created_at", dayStart);
  if ((count ?? 0) > GBP_DAILY_CAP_PER_LOCATION) {
    await release();
    throw new Error(`Google-friendly pace: ${GBP_DAILY_CAP_PER_LOCATION} replies/posts per location per 24 hours is the limit. Continue tomorrow.`);
  }
  return slot.id as string;
}

/** Runs one Google Business Profile write inside the pacing rule. A failed
 *  call gives its slot back so it doesn't count against the pace. */
export async function paceGbpWrite<T>(location: string, kind: string, write: () => Promise<T>): Promise<T> {
  const slotId = await reserveGbpWrite(location, kind);
  try {
    return await write();
  } catch (error) {
    await db.from("gbp_write_log").delete().eq("id", slotId);
    throw error;
  }
}

export async function replyToReview(token: string, loc: GbpLocation, reviewId: string, comment: string) {
  if (!REVIEW_ID.test(reviewId)) throw new Error("Invalid review id.");
  const text = comment.trim();
  if (!text || text.length > 4096) throw new Error("A reply needs 1–4096 characters.");
  return paceGbpWrite(loc.name, "review_reply", () =>
    gapi<{ comment: string; updateTime: string }>(token, `${v4(loc)}/reviews/${reviewId}/reply`, { method: "PUT", body: JSON.stringify({ comment: text }) })
  );
}

export async function deleteReviewReply(token: string, loc: GbpLocation, reviewId: string) {
  if (!REVIEW_ID.test(reviewId)) throw new Error("Invalid review id.");
  await paceGbpWrite(loc.name, "review_reply_delete", () => gapi(token, `${v4(loc)}/reviews/${reviewId}/reply`, { method: "DELETE" }));
}

// ── Reusing one Google grant across projects ──────────────────────────
// Shoaib's own Google account manages every client's Business Profile, so
// a single sign-in is enough: other projects copy that grant and get the
// location whose name matches the project.

const STOP = new Set(["multan", "the", "and", "pvt", "ltd", "private", "limited", "company", "main", "office", "best"]);
const words = (s: string) =>
  new Set(
    s
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !STOP.has(w))
  );

/** The location clearly named after the project (all/most of the project
 *  name's words in the location title), or null when it's ambiguous. */
export function matchLocation(locations: GbpLocation[], projectName: string): GbpLocation | null {
  const want = words(projectName);
  if (!want.size) return null;
  const scored = locations
    .map((l) => {
      const have = words(l.title);
      const shared = [...want].filter((w) => have.has(w)).length;
      return { l, score: shared / want.size, shared };
    })
    .filter((x) => x.score >= 0.6 && x.shared >= 1)
    .sort((a, b) => b.score - a.score);
  if (!scored.length) return null;
  if (scored.length > 1 && scored[1].score === scored[0].score) return null;
  return scored[0].l;
}

/** Existing grants, one per Google account (the newest project using it).
 *  Never a client's own login from the portal: that one is for their project only. */
export async function existingGrants(): Promise<{ sourceProjectId: string; email: string | null; locations: number }[]> {
  const { data } = await db.from("gbp_connections").select("project_id, connected_email, locations, connected_at").is("portal_client_id", null).order("connected_at", { ascending: false });
  const seen = new Map<string, { sourceProjectId: string; email: string | null; locations: number }>();
  for (const r of (data ?? []) as { project_id: string; connected_email: string | null; locations: GbpLocation[] }[]) {
    const k = r.connected_email ?? r.project_id;
    if (!seen.has(k)) seen.set(k, { sourceProjectId: r.project_id, email: r.connected_email, locations: r.locations.length });
  }
  return [...seen.values()];
}

/** Gives `projectId` the same Google grant as `sourceProjectId`, picking the
 *  matching location when there is one. Returns the chosen location. */
export async function linkFromGrant(projectId: string, sourceProjectId: string, projectName: string): Promise<GbpLocation | null> {
  const { data: src } = await db
    .from("gbp_connections")
    .select("refresh_token_enc, connected_email, locations")
    .eq("project_id", sourceProjectId)
    .is("portal_client_id", null)
    .maybeSingle();
  if (!src) throw new Error("That Google connection no longer exists.");
  const locations = src.locations as GbpLocation[];
  const match = matchLocation(locations, projectName);
  const { error } = await db.from("gbp_connections").upsert(
    {
      project_id: projectId,
      refresh_token_enc: src.refresh_token_enc,
      connected_email: src.connected_email,
      locations,
      selected_location: match?.name ?? null,
      portal_client_id: null,
      connected_at: new Date().toISOString(),
    },
    { onConflict: "project_id" }
  );
  if (error) throw new Error(error.message);
  return match;
}

// ── Planner → Google Business posts ───────────────────────────────────

export const GBP_PLATFORM = "google_business";

/** The location a project's Planner posts go to, or null when the project
 *  has no Google Business connection / no chosen location. */
export async function gbpPlannerLocation(projectId: string): Promise<GbpLocation | null> {
  const conn = await getGbpConnection(projectId);
  return conn ? findLocation(conn) : null;
}

/** Google rejects Business Profile posts whose text contains a phone number,
 *  and caps the text at 1500 characters. The whole contact block is dropped —
 *  phone, email, website, address lines (Shoaib, 2026-09-30: "Text +
 *  Hashtags kafi hain"); the profile already shows them with a Call button. */
const CONTACT_LINE = [
  /(\+?\d[\d\s().-]{7,}\d)/, // phone
  /[\w.+-]+@[\w-]+\.[\w.]+/, // email
  /(https?:\/\/|www\.)\S+/i, // link
  /^\s*(📞|☎️?|📱|📧|✉️?|📩|📍|🌐|🔗|💬|📲)/u, // a contact-line emoji
  /^\s*(call|phone|tel|whats\s?app|email|e-mail|website|web|address|location)\s*[:：]/i,
  // A call-to-action line (Shoaib, 2026-10-02: "CTA nai jana chaiye") — a
  // short line of its own that opens with an action word or a pointer emoji.
  /^\s*(👉|➡️?|⬇️?|👇)/u,
  /^\s*(book|call|dm|message us|whats\s?app|order|reserve|visit|contact|get in touch|inquire|enquire|shop|buy|grab|claim|register|sign up|apply|click|tap|reach out|secure your|schedule (?:your|a)|send us|drop us|walk in|come visit)\b.{0,80}$/i,
];

export function gbpCaption(caption: string): string {
  const text = caption
    .split("\n")
    .filter((line) => !CONTACT_LINE.some((re) => re.test(line)))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return text.length > 1500 ? text.slice(0, 1497).trimEnd() + "..." : text;
}

export function isGbpPaceError(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith("Google-friendly pace");
}

/** One photo "update" post on the location — through the pacing gate. */
export const GBP_POST_KINDS = ["planner_post", "backfill_post"] as const;

export async function publishGbpPhotoPost(
  projectId: string,
  loc: GbpLocation,
  caption: string,
  imageUrl: string,
  kind: (typeof GBP_POST_KINDS)[number] = "planner_post"
) {
  const summary = gbpCaption(caption);
  if (!summary) throw new Error("The caption is empty once contact details are removed — Google Business posts need some text.");
  const token = await gbpAccessToken(projectId);
  return paceGbpWrite(loc.name, kind, () =>
    gapi<{ name: string; searchUrl?: string; state?: string }>(token, `${v4(loc)}/localPosts`, {
      method: "POST",
      body: JSON.stringify({ languageCode: "en", summary, topicType: "STANDARD", media: [{ mediaFormat: "PHOTO", sourceUrl: imageUrl }] }),
    })
  );
}
