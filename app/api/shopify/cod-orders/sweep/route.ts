import { isCronRequest } from "@/lib/cron-auth";
import { runCodSweep } from "@/lib/whatsapp/cod-confirm";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Every 15 minutes (Supabase pg_cron 'cod-confirm'): reminders and orders nobody confirmed. */
export async function GET(request: Request) {
  if (!(await isCronRequest(request))) return Response.json({ error: "Unauthorized" }, { status: 401 });
  return Response.json({ ok: true, done: await runCodSweep() });
}
