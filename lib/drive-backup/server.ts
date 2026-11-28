import "server-only";
import { db } from "@/lib/dashboard/db";
import { refreshAccessToken } from "@/lib/gbp";
import { getGoogleAccessToken } from "@/lib/google-oauth-token";
import { rateLimit } from "@/lib/rate-limit";
import { decryptToken } from "@/lib/social-crypto";
import { bearerKey, FILE_ID, hashBackupKey, inFolder } from "./core";

export type BackupKey = {
  id: string;
  label: string;
  folder_id: string;
  max_file_bytes: number;
  own_drive: boolean;
  google_email: string | null;
  google_refresh_token_enc: string | null;
};
export type DriveFile = { id: string; name: string; size?: string; mimeType: string; createdTime: string; md5Checksum?: string };

const DRIVE = "https://www.googleapis.com/drive/v3";
export const FILE_FIELDS = "id,name,size,mimeType,createdTime,md5Checksum";

export const fail = (status: number, error: string) => Response.json({ error }, { status, headers: { "cache-control": "no-store" } });

/** The key's row, or the error response to return. A request that fails here never reaches Google. */
export async function authBackupKey(req: Request): Promise<BackupKey | Response> {
  const key = bearerKey(req.headers.get("authorization"));
  if (!key) return fail(401, "Send your backup key as: Authorization: Bearer absbk_…");
  const { data, error } = await db
    .from("drive_backup_keys")
    .select("id, label, folder_id, max_file_bytes, own_drive, google_email, google_refresh_token_enc")
    .eq("key_hash", hashBackupKey(key))
    .is("revoked_at", null)
    .maybeSingle();
  if (error) return fail(503, "Backup service is unavailable. Try again later.");
  if (!data) return fail(401, "This backup key is not valid or was revoked.");
  if (!(await rateLimit(`drive-backup:${data.id}`, 60, 60))) return fail(429, "Too many requests. Wait a minute and try again.");
  await db.from("drive_backup_keys").update({ last_used_at: new Date().toISOString() }).eq("id", data.id);
  return { ...data, max_file_bytes: Number(data.max_file_bytes) } as BackupKey;
}

export class DriveNotConnected extends Error {}

/** A key with its own Google account always uses that account; only a key without one uses ABS's Drive. */
async function accessToken(key: BackupKey): Promise<string> {
  if (key.google_refresh_token_enc) {
    try {
      return await refreshAccessToken(decryptToken(key.google_refresh_token_enc));
    } catch {
      throw new DriveNotConnected("Google access for this key was removed or expired. Connect your Google Drive again: POST /connect.");
    }
  }
  if (key.own_drive) throw new DriveNotConnected("Connect your Google Drive first: POST /connect, then open connect_url in a browser.");
  return getGoogleAccessToken("google_drive");
}

/** Runs a handler, turning "not connected yet" into a 409 the caller can act on. */
export async function withDrive(handler: () => Promise<Response>): Promise<Response> {
  try {
    return await handler();
  } catch (error) {
    if (error instanceof DriveNotConnected) return fail(409, error.message);
    throw error;
  }
}

export async function driveFetch(key: BackupKey, path: string, init: RequestInit = {}): Promise<Response> {
  const token = await accessToken(key);
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${token}`);
  return fetch(path.startsWith("https://") ? path : `${DRIVE}/${path}`, { ...init, headers, cache: "no-store" });
}

/** The file only when it sits in this key's folder and is not in the trash; anything else looks missing. */
export async function fileInFolder(key: BackupKey, id: string): Promise<DriveFile | null> {
  if (!FILE_ID.test(id)) return null;
  const res = await driveFetch(key, `files/${id}?fields=${FILE_FIELDS},parents,trashed&supportsAllDrives=true`);
  if (!res.ok) return null;
  const file = (await res.json()) as DriveFile & { parents?: string[]; trashed?: boolean };
  if (file.trashed || !inFolder(file.parents, key.folder_id)) return null;
  return { id: file.id, name: file.name, size: file.size, mimeType: file.mimeType, createdTime: file.createdTime, md5Checksum: file.md5Checksum };
}
