import "server-only";
import { db } from "../../dashboard/db";
import { getVaultCredential } from "../../marketing-vault";
import { rateLimit } from "../../rate-limit";
import { fromEmail, isResendConfigured, resend } from "../../resend";
import { remember } from "../booking-bot/cache";
import { contactFor, sendText, type GuestMessage } from "../index";
import { deliverTemplate } from "../templates";
import { answerPress, startOrder, sweepOrders, type CodRow, type Deps } from "./flow";
import { parseCodConfig, type CodConfig, type CodOrder } from "./rules";
import { orderOpen, tagOrder } from "./shopify";

/** Cash-on-delivery confirmation on WhatsApp (docs/COD-CONFIRMATION.md). Off until the API Vault has a complete "cod_confirm" entry. */

const log = (line: string) => console.error("[cod-confirm]", line);
const COLUMNS = "id, order_id, order_name, customer, total, phone, contact_id, status, wamid, sent_at, reminded_at, created_at";

const vault = remember<CodConfig | null>({ freshMs: 60_000, staleMs: 60_000 });
const noEntry = (error: unknown) => {
  if (error instanceof Error && error.message.startsWith("No active")) return null; // the normal state of "off"
  throw error;
};
export const codConfig = () =>
  vault("config", async () => {
    const fields = await getVaultCredential("cod_confirm").catch(noEntry);
    return fields && parseCodConfig(fields);
  });

async function account(cfg: CodConfig): Promise<string> {
  const { data, error } = await db.from("wa_accounts").select("id, display_phone");
  if (error) throw new Error(`numbers: ${error.code}`);
  const found = data.find((a) => String(a.display_phone ?? "").replace(/\D/g, "") === cfg.phone);
  if (!found) throw new Error("the store's WhatsApp number is not linked");
  return found.id as string;
}

function deps(cfg: CodConfig): Deps {
  const orders = () => db.from("wa_cod_orders");
  const must = <T>(r: { data: T; error: { code?: string; message: string } | null }): T => {
    if (r.error) throw new Error(`database: ${r.error.code ?? r.error.message}`);
    return r.data;
  };
  return {
    now: () => new Date(),
    async create(o, contactId) {
      const { data, error } = await orders()
        .insert({ order_id: o.id, order_name: o.name, customer: o.customer, total: o.total, phone: o.phone, contact_id: contactId })
        .select(COLUMNS)
        .single();
      if (error?.code === "23505") return null;
      return must({ data: data as CodRow, error });
    },
    waiting: async () => must(await orders().select(COLUMNS).eq("status", "pending").order("created_at").limit(100)) as CodRow[],
    async byMessage(wamid, contactId) {
      for (const column of ["wamid", "reminder_wamid"]) {
        const row = must(await orders().select(COLUMNS).eq(column, wamid).eq("contact_id", contactId).maybeSingle());
        if (row) return row as CodRow;
      }
      return null;
    },
    update: async (id, patch) => void must(await orders().update(patch).eq("id", id)),
    move: async (id, from, to) => must(await orders().update({ status: to, updated_at: new Date().toISOString() }).eq("id", id).eq("status", from).select("id"))!.length > 0,
    claimReminder: async (id) =>
      must(await orders().update({ reminded_at: new Date().toISOString() }).eq("id", id).eq("status", "pending").is("reminded_at", null).select("id"))!.length > 0,
    contact: async (phone, name) => (await contactFor(await account(cfg), phone, name === "there" ? undefined : name, true)).id,
    allow: (phone) => rateLimit(`cod-confirm:${phone}`, 5, 86_400),
    sendTemplate: (contactId, template, values) => deliverTemplate(contactId, template, values, { automatic: true }),
    sendText: (contactId, text) => sendText(contactId, text, "auto", { kind: "cod_confirm" }),
    async seen(row) {
      const message = row.wamid ? must(await db.from("wa_messages").select("status").eq("wamid", row.wamid).maybeSingle()) : null;
      const contact = row.contact_id ? must(await db.from("wa_contacts").select("last_inbound_at").eq("id", row.contact_id).maybeSingle()) : null;
      return { delivery: (message?.status as string | undefined) ?? null, wroteAt: (contact?.last_inbound_at as string | undefined) ?? null };
    },
    orderOpen: (id) => orderOpen(cfg, id),
    tag: (id, add, remove) => tagOrder(cfg, id, add, remove),
    async email(subject, text) {
      if (!isResendConfigured) return log("email is not set up");
      const { error } = await resend.emails.send({ from: fromEmail, to: cfg.alertEmail, subject: subject.replace(/[\r\n]+/g, " "), text });
      if (error) log(`email: ${error.message}`);
    },
  };
}

/** After Shopify has its answer. Never throws. */
export async function runNewOrder(cfg: CodConfig, order: CodOrder): Promise<void> {
  await startOrder(order, cfg, deps(cfg)).catch((e) => log(`order ${order.name}: ${e instanceof Error ? e.message : "unknown"}`));
}

/** Button presses among the messages a webhook just stored. Never throws. */
export async function runCodAnswers(messages: GuestMessage[]): Promise<void> {
  const presses = messages.filter((m) => m.type === "button");
  if (!presses.length) return;
  try {
    const cfg = await codConfig();
    if (cfg) for (const m of presses) await answerPress(m, deps(cfg));
  } catch (e) {
    log(`answer: ${e instanceof Error ? e.message : "unknown"}`);
  }
}

export async function runCodSweep() {
  const cfg = await codConfig();
  return cfg ? sweepOrders(deps(cfg)) : { off: 1 };
}
