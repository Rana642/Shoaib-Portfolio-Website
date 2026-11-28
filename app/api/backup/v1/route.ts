import { authBackupKey } from "@/lib/drive-backup/server";

export const dynamic = "force-dynamic";

// GET /api/backup/v1: checks the key and tells the caller what it may do and where backups go.
export async function GET(req: Request) {
  const key = await authBackupKey(req);
  if (key instanceof Response) return key;
  const drive = key.google_refresh_token_enc ? { connected: true, google_account: key.google_email } : key.own_drive ? { connected: false, next_step: "POST /connect" } : { connected: true, google_account: "provided by Ads by Shoaib" };
  return Response.json({ ok: true, label: key.label, max_file_bytes: key.max_file_bytes, drive }, { headers: { "cache-control": "no-store" } });
}
