import { publicOrigin } from "@/lib/public-origin";
import { backupConnectUrl } from "@/lib/drive-backup/connect";
import { authBackupKey } from "@/lib/drive-backup/server";

export const dynamic = "force-dynamic";

// POST /api/backup/v1/connect: a link (valid 30 minutes) to open in a browser and sign in with the Google
// account whose Drive should hold the backups. Connecting again moves the key to the new account.
export async function POST(req: Request) {
  const key = await authBackupKey(req);
  if (key instanceof Response) return key;
  const connectUrl = await backupConnectUrl(publicOrigin(req), key.id);
  return Response.json({ connect_url: connectUrl, expires_in: "30 minutes" }, { headers: { "cache-control": "no-store" } });
}
