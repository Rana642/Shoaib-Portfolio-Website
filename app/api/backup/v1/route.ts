import { authBackupKey } from "@/lib/drive-backup/server";

export const dynamic = "force-dynamic";

// GET /api/backup/v1: checks the key and tells the caller what it may do.
export async function GET(req: Request) {
  const key = await authBackupKey(req);
  if (key instanceof Response) return key;
  return Response.json({ ok: true, label: key.label, max_file_bytes: key.max_file_bytes }, { headers: { "cache-control": "no-store" } });
}
