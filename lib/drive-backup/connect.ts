import "server-only";
import { db } from "@/lib/dashboard/db";
import { appCredentials, emailFromIdToken, exchangeCode, GBP_CALLBACK_PATH } from "@/lib/gbp";
import { encryptToken } from "@/lib/social-crypto";
import { connectState, DRIVE_FILE_SCOPE, grantedDriveFile, readConnectState } from "./core";

// "Connect your own Google Drive" for a backup key: the client's developer signs in with their own Google
// account, so backups use their storage. Scope drive.file: ABS sees only the folder and files it makes.

function stateSecret(): string {
  const s = process.env.OFFLINE_CONVERSIONS_SECRET;
  if (!s) throw new Error("OFFLINE_CONVERSIONS_SECRET is not set");
  return s;
}

export async function backupConnectUrl(origin: string, keyId: string): Promise<string> {
  const { clientId } = await appCredentials();
  const u = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  u.searchParams.set("client_id", clientId);
  u.searchParams.set("redirect_uri", origin + GBP_CALLBACK_PATH);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", `openid email ${DRIVE_FILE_SCOPE}`);
  // offline + consent: always a refresh token, even on a reconnect.
  u.searchParams.set("access_type", "offline");
  u.searchParams.set("prompt", "consent");
  u.searchParams.set("state", connectState(keyId, Date.now(), stateSecret()));
  return u.toString();
}

const page = (title: string, body: string, status = 200) =>
  new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>` +
      `<style>body{font:16px/1.6 system-ui,sans-serif;background:#FAFAFA;color:#0F0F14;margin:0;padding:48px 16px}main{max-width:520px;margin:0 auto}h1{font-size:22px;margin:0 0 12px}</style></head>` +
      `<body><main><h1>${title}</h1><p>${body}</p></main></body></html>`,
    { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
  );

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Google's redirect for a backup connect (routed here from /api/gbp/callback by the "bk:" state). */
export async function backupCallback(url: URL): Promise<Response> {
  const keyId = readConnectState(url.searchParams.get("state") ?? "", Date.now(), stateSecret());
  if (!keyId) return page("Link expired", "This connect link is not valid or has expired. Ask the API for a new one (POST /connect) and try again.", 400);
  if (url.searchParams.get("error")) return page("Not connected", "Google sign-in was cancelled. Nothing was changed.", 400);
  const code = url.searchParams.get("code");
  if (!code) return page("Not connected", "Google didn't send a sign-in code. Try the connect link again.", 400);

  const { data: key } = await db.from("drive_backup_keys").select("id, label").eq("id", keyId).is("revoked_at", null).maybeSingle();
  if (!key) return page("Not connected", "This backup key was revoked.", 400);

  try {
    const tokens = await exchangeCode(code, url.origin);
    if (!tokens.refresh_token) throw new Error("Google didn't return a refresh token. Remove the app at myaccount.google.com/permissions and connect again.");
    if (!grantedDriveFile(tokens.scope)) throw new Error("Google Drive access was not allowed. Connect again and tick the Google Drive box.");
    const res = await fetch("https://www.googleapis.com/drive/v3/files?fields=id,name", {
      method: "POST",
      headers: { authorization: `Bearer ${tokens.access_token}`, "content-type": "application/json" },
      body: JSON.stringify({ name: `Backups — ${key.label}`, mimeType: "application/vnd.google-apps.folder" }),
      cache: "no-store",
    });
    const folder = (await res.json()) as { id?: string; name?: string };
    if (!res.ok || !folder.id) throw new Error(`Could not create the backup folder in your Drive (${res.status}).`);
    const email = emailFromIdToken(tokens.id_token);
    const { error } = await db
      .from("drive_backup_keys")
      .update({ google_refresh_token_enc: encryptToken(tokens.refresh_token), google_email: email, folder_id: folder.id, connected_at: new Date().toISOString() })
      .eq("id", key.id);
    if (error) throw new Error("Could not save the connection. Try again.");
    return page("Google Drive connected", `Backups for this key now go to the folder <b>${escape(folder.name ?? "")}</b> in ${escape(email ?? "your")} Google Drive. You can close this tab.`);
  } catch (error) {
    return page("Not connected", escape(error instanceof Error ? error.message : "Connect failed."), 400);
  }
}
