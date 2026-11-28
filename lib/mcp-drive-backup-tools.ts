import "server-only";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { db } from "./dashboard/db";
import { DEFAULT_MAX_FILE_BYTES, FILE_ID, newBackupKey } from "./drive-backup/core";
import { getGoogleAccessToken } from "./google-oauth-token";

async function absDrive(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${await getGoogleAccessToken("google_drive")}`);
  return fetch(`https://www.googleapis.com/drive/v3/${path}`, { ...init, headers, cache: "no-store" });
}

// ADMIN-only: keys for the client Drive backup API (app/api/backup/v1). Each key reaches one
// Drive folder only; the Google token never leaves ABS. Writes need confirm=true.

const BASE_URL = "https://adsbyshoaib.com/api/backup/v1";
const FOLDER = "application/vnd.google-apps.folder";
const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const json = (d: unknown) => text(JSON.stringify(d, null, 2));
const fail = (e: unknown) => ({ content: [{ type: "text" as const, text: `Error: ${e instanceof Error ? e.message : String(e)}` }], isError: true });

async function folderFor(label: string, folderId?: string): Promise<{ id: string; name: string }> {
  if (folderId) {
    const res = await absDrive(`files/${folderId}?fields=id,name,mimeType,trashed&supportsAllDrives=true`);
    const file = (await res.json()) as { id?: string; name?: string; mimeType?: string; trashed?: boolean };
    if (!res.ok || file.mimeType !== FOLDER || file.trashed) throw new Error("folder_id is not a Drive folder this account can see.");
    return { id: file.id!, name: file.name! };
  }
  const res = await absDrive("files?supportsAllDrives=true&fields=id,name", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: `Backup — ${label}`, mimeType: FOLDER }),
  });
  const file = (await res.json()) as { id?: string; name?: string };
  if (!res.ok || !file.id) throw new Error(`Could not create the Drive folder (${res.status}).`);
  return { id: file.id, name: file.name! };
}

export function registerDriveBackupTools(server: McpServer): void {
  server.registerTool(
    "drive_backup_key_create",
    {
      title: "Drive backup API — create a client key",
      description: `Creates an API key a client's developer can use for backups (e.g. a cron job) into ONE Google Drive folder, through ${BASE_URL}. The key can list, upload, download and trash files in that folder only, nothing else in Drive. Without folder_id a new folder "Backup — <label>" is made. The full key is shown ONCE in the result; only its hash is stored. Give the developer the key plus docs/Drive-Backup-API-Guide.pdf. own_drive=true (recommended for clients): no folder in ABS's Drive; the developer connects their own Google Drive once (POST /connect) so backups use their storage, and the key refuses to work until then. confirm=false (default) only previews.`,
      inputSchema: {
        label: z.string().trim().min(2).max(80),
        own_drive: z.boolean().optional(),
        folder_id: z.string().regex(FILE_ID).optional(),
        max_file_mb: z.number().int().min(1).max(10240).optional(),
        confirm: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ label, own_drive, folder_id, max_file_mb, confirm }: { label: string; own_drive?: boolean; folder_id?: string; max_file_mb?: number; confirm?: boolean }) => {
      try {
        const maxBytes = max_file_mb ? max_file_mb * 1024 * 1024 : DEFAULT_MAX_FILE_BYTES;
        const where = own_drive ? "the developer's own Google Drive (they connect it once)" : folder_id ? `ABS folder ${folder_id}` : `a new ABS folder "Backup — ${label}"`;
        if (!confirm) return text(`PREVIEW: a key "${label}" for ${where}, files up to ${Math.round(maxBytes / 1024 / 1024)} MB. Re-run with confirm=true.`);
        // An own-drive key gets its real folder when the developer connects (lib/drive-backup/connect.ts).
        const folder = own_drive ? null : await folderFor(label, folder_id);
        const { key, hash, hint } = newBackupKey();
        const { data, error } = await db
          .from("drive_backup_keys")
          .insert({ label, key_hash: hash, key_hint: hint, folder_id: folder?.id ?? "pending", own_drive: Boolean(own_drive), max_file_bytes: maxBytes })
          .select("id")
          .single();
        if (error) throw new Error(error.message);
        return json({
          id: data.id,
          key,
          shown_once: "Copy the key now; it cannot be shown again. Revoke with drive_backup_key_revoke.",
          base_url: BASE_URL,
          folder: folder ? { id: folder.id, name: folder.name, link: `https://drive.google.com/drive/folders/${folder.id}` } : "made in the developer's Drive when they connect (POST /connect)",
          max_file_bytes: maxBytes,
        });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "drive_backup_key_list",
    {
      title: "Drive backup API — list client keys",
      description: "Lists the backup API keys: label, hint, folder, when last used, and whether revoked. Never shows the keys themselves.",
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      try {
        const { data, error } = await db
          .from("drive_backup_keys")
          .select("id, label, key_hint, folder_id, own_drive, google_email, connected_at, max_file_bytes, created_at, last_used_at, revoked_at")
          .order("created_at", { ascending: false });
        if (error) throw new Error(error.message);
        return json(data ?? []);
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "drive_backup_key_revoke",
    {
      title: "Drive backup API — revoke a client key",
      description: "Revokes one backup key at once; the client's next request is refused. Files already in the folder stay. confirm=false (default) only previews.",
      inputSchema: { id: z.string().uuid(), confirm: z.boolean().optional() },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ id, confirm }: { id: string; confirm?: boolean }) => {
      try {
        const { data, error } = await db.from("drive_backup_keys").select("label, revoked_at").eq("id", id).maybeSingle();
        if (error) throw new Error(error.message);
        if (!data) return text("No backup key with that id.");
        if (data.revoked_at) return text(`"${data.label}" was already revoked on ${data.revoked_at}.`);
        if (!confirm) return text(`PREVIEW: revoke "${data.label}". Re-run with confirm=true.`);
        const { error: updateError } = await db.from("drive_backup_keys").update({ revoked_at: new Date().toISOString() }).eq("id", id);
        if (updateError) throw new Error(updateError.message);
        return text(`Revoked "${data.label}".`);
      } catch (e) {
        return fail(e);
      }
    },
  );
}
