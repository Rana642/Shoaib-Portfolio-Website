import { authBackupKey, driveFetch, fail, fileInFolder, withDrive } from "@/lib/drive-backup/server";
import { logDriveError } from "../../log";

export const dynamic = "force-dynamic";
// A large backup streams through this function; Vercel stops it after this many seconds.
export const maxDuration = 300;

type Ctx = { params: Promise<{ id: string }> };

// GET /api/backup/v1/files/{id}: downloads one file from this key's folder.
export async function GET(req: Request, { params }: Ctx) {
  const key = await authBackupKey(req);
  if (key instanceof Response) return key;
  const { id } = await params;
  return withDrive(async () => {
    const file = await fileInFolder(key, id);
    if (!file) return fail(404, "No such file in your backup folder.");
    const res = await driveFetch(key, `files/${file.id}?alt=media&supportsAllDrives=true`);
    if (!res.ok || !res.body) return logDriveError("download", res);
    const headers = new Headers({
      "content-type": "application/octet-stream",
      "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    const length = res.headers.get("content-length");
    if (length) headers.set("content-length", length);
    return new Response(res.body, { status: 200, headers });
  });
}

// DELETE /api/backup/v1/files/{id}: moves one file to the Drive trash (Google empties it after 30 days).
export async function DELETE(req: Request, { params }: Ctx) {
  const key = await authBackupKey(req);
  if (key instanceof Response) return key;
  const { id } = await params;
  return withDrive(async () => {
    const file = await fileInFolder(key, id);
    if (!file) return fail(404, "No such file in your backup folder.");
    const res = await driveFetch(key, `files/${file.id}?supportsAllDrives=true`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ trashed: true }),
    });
    if (!res.ok) return logDriveError("delete", res);
    return Response.json({ trashed: true, id: file.id }, { headers: { "cache-control": "no-store" } });
  });
}
