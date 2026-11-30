import "server-only";
import { NextResponse } from "next/server";
import { getGoogleAccessToken } from "@/lib/google-oauth-token";
import { verifyDriveDownload } from "@/lib/drive-download-link";

export const dynamic = "force-dynamic";

// Every byte streamed here is billed hosting transfer (Vercel paused the site on 30 Nov 2026 after
// Drive videos went through this route), so only small files pass. Big ones are downloaded straight
// from Google (Drive for Desktop or rclone on the PC).
const MAX_BYTES = 25 * 1024 * 1024;

// GET /api/drive-download?id=<fileId>&sig=<hmac>
// Streams one Drive file to a caller who holds a valid signed link.
export async function GET(req: Request) {
  const url = new URL(req.url);
  const id = url.searchParams.get("id") ?? "";
  const sig = url.searchParams.get("sig") ?? "";
  if (!id.match(/^[A-Za-z0-9_-]{10,}$/) || !verifyDriveDownload(id, sig)) {
    return NextResponse.json({ ok: false, error: "invalid or expired link" }, { status: 401 });
  }

  const token = await getGoogleAccessToken("google_drive");
  const meta = await fetch(`https://www.googleapis.com/drive/v3/files/${id}?fields=name,size&supportsAllDrives=true`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  if (!meta.ok) return NextResponse.json({ ok: false, error: `Drive ${meta.status}` }, { status: 502 });
  const { name, size } = (await meta.json()) as { name?: string; size?: string };
  if (Number(size ?? 0) > MAX_BYTES) {
    return NextResponse.json(
      { ok: false, error: `"${name}" is ${Math.round(Number(size) / 1024 / 1024)} MB; links pass files up to 25 MB. Download it straight from Google Drive (Drive for Desktop or rclone).` },
      { status: 413 },
    );
  }

  const res = await fetch(`https://www.googleapis.com/drive/v3/files/${id}?alt=media&supportsAllDrives=true`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  if (!res.ok || !res.body) {
    return NextResponse.json({ ok: false, error: `Drive ${res.status}` }, { status: 502 });
  }
  const headers = new Headers();
  headers.set("content-type", res.headers.get("content-type") ?? "application/octet-stream");
  const len = res.headers.get("content-length");
  if (len) headers.set("content-length", len);
  headers.set("content-disposition", `attachment; filename="${id}"`);
  return new Response(res.body, { status: 200, headers });
}
