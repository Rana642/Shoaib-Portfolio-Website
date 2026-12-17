import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/dashboard/auth";
import { portalClientId } from "@/lib/dashboard/roles";
import { memoryLimit, readBrowserReport } from "@/lib/portal/error-report";
import { savePortalError } from "@/lib/portal/error-store";

const limit = memoryLimit(20, 60 * 60 * 1000);

/**
 * The portal's error page reports what the browser saw. Signed-in portal
 * users only, checked from the session alone (no database), so it still works
 * when the database is what failed.
 */
export async function POST(request: Request) {
  const user = await getSessionUser("portal");
  if (!user || !portalClientId(user)) return NextResponse.json({ error: "Signed out." }, { status: 401 });
  if (!limit(user.id)) return NextResponse.json({ error: "Too many reports." }, { status: 429 });
  const raw = await request.text();
  if (raw.length > 20_000) return NextResponse.json({ error: "Too large." }, { status: 413 });
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    body = null;
  }
  const report = readBrowserReport(body, user.id);
  if (!report) return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  await savePortalError(report);
  return NextResponse.json({ ok: true });
}
