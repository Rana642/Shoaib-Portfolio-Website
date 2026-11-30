import { db } from "@/lib/dashboard/db";
import { rateLimit } from "@/lib/rate-limit";
import { afterOf, hashWatchKey, watchBearer } from "@/lib/wa-watch";

export const dynamic = "force-dynamic";

const fail = (status: number, error: string) => Response.json({ error }, { status, headers: { "cache-control": "no-store" } });

type Row = {
  id: string;
  sent_at: string;
  type: string;
  body: string | null;
  wa_contacts: { name: string | null; wa_id: string } | null;
  wa_accounts: { display_phone: string | null; label: string | null } | null;
};

// GET /api/wa-watch/v1/new?after=<ISO time>: inbound WhatsApp messages at or after that time, oldest first
// (at most 50). Used by scripts/wa-watch.mjs; the caller drops ids it has already seen.
export async function GET(req: Request) {
  const key = watchBearer(req.headers.get("authorization"));
  if (!key) return fail(401, "Send the watch key as: Authorization: Bearer abswatch_…");
  const { data: row, error } = await db.from("wa_watch_keys").select("id").eq("key_hash", hashWatchKey(key)).is("revoked_at", null).maybeSingle();
  if (error) return fail(503, "Unavailable. Try again later.");
  if (!row) return fail(401, "This watch key is not valid or was revoked.");
  if (!(await rateLimit(`wa-watch:${row.id}`, 30, 60))) return fail(429, "Too many requests.");

  const after = afterOf(new URL(req.url).searchParams.get("after"), Date.now());
  const { data, error: listError } = await db
    .from("wa_messages")
    .select("id, sent_at, type, body, wa_contacts(name, wa_id), wa_accounts(display_phone, label)")
    .eq("direction", "in")
    .gte("sent_at", after)
    .order("sent_at", { ascending: true })
    .limit(50);
  if (listError) return fail(503, "Unavailable. Try again later.");

  const messages = ((data ?? []) as unknown as Row[]).map((m) => ({
    id: m.id,
    at: m.sent_at,
    from: m.wa_contacts?.wa_id ?? null,
    name: m.wa_contacts?.name ?? null,
    to: m.wa_accounts?.label ?? m.wa_accounts?.display_phone ?? null,
    type: m.type,
    text: m.body ? m.body.slice(0, 500) : null,
  }));
  return Response.json({ messages, now: new Date().toISOString() }, { headers: { "cache-control": "no-store" } });
}
