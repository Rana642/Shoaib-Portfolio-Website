import { pageSizeOf, parseUploadRequest } from "@/lib/drive-backup/core";
import { authBackupKey, driveFetch, fail, FILE_FIELDS, withDrive } from "@/lib/drive-backup/server";
import { logDriveError } from "../log";

export const dynamic = "force-dynamic";

// GET /api/backup/v1/files: the files in this key's folder, newest first.
export async function GET(req: Request) {
  const key = await authBackupKey(req);
  if (key instanceof Response) return key;
  const url = new URL(req.url);
  const params = new URLSearchParams({
    q: `'${key.folder_id}' in parents and trashed = false`,
    orderBy: "createdTime desc",
    pageSize: String(pageSizeOf(url.searchParams.get("page_size"))),
    fields: `nextPageToken,files(${FILE_FIELDS})`,
    supportsAllDrives: "true",
    includeItemsFromAllDrives: "true",
  });
  const pageToken = url.searchParams.get("page_token");
  if (pageToken) {
    if (pageToken.length > 1024) return fail(400, "page_token is not valid.");
    params.set("pageToken", pageToken);
  }
  return withDrive(async () => {
    const res = await driveFetch(key, `files?${params}`);
    if (!res.ok) return logDriveError("list", res);
    const body = (await res.json()) as { files?: unknown[]; nextPageToken?: string };
    return Response.json({ files: body.files ?? [], next_page_token: body.nextPageToken ?? null }, { headers: { "cache-control": "no-store" } });
  });
}

// POST /api/backup/v1/files { name, size, mime_type }: starts a resumable upload into this key's folder.
// The caller PUTs the bytes straight to Google at upload_url; that URL can only finish this one upload.
export async function POST(req: Request) {
  const key = await authBackupKey(req);
  if (key instanceof Response) return key;
  const parsed = parseUploadRequest(await req.json().catch(() => null), key.max_file_bytes);
  if (typeof parsed === "string") return fail(400, parsed);
  return withDrive(async () => {
    const res = await driveFetch(key, `https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=${FILE_FIELDS}`, {
      method: "POST",
      headers: {
        "content-type": "application/json; charset=UTF-8",
        "x-upload-content-type": parsed.mimeType,
        "x-upload-content-length": String(parsed.size),
      },
      body: JSON.stringify({ name: parsed.name, parents: [key.folder_id], appProperties: { backup_key: key.id } }),
    });
    const location = res.headers.get("location");
    if (!res.ok || !location) return logDriveError("upload session", res);
    return Response.json(
      { upload_url: location, method: "PUT", headers: { "content-type": parsed.mimeType, "content-length": parsed.size }, expires_in: "about 1 week" },
      { status: 201, headers: { "cache-control": "no-store" } },
    );
  });
}
