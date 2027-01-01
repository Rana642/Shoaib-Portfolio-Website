import "server-only";
import { db } from "../../dashboard/db";
import { getVaultCredential } from "../../marketing-vault";
import { rateLimit } from "../../rate-limit";
import { fromEmail, isResendConfigured, resend } from "../../resend";
import { remember } from "../booking-bot/cache";
import { contactFor, sendInteractive, sendText, type GuestMessage } from "../index";
import { deliverTemplate } from "../templates";
import { answerPress, startOrder, sweepOrders, type CodRow, type Deps } from "./flow";
import { answerOffer, orderAnswered, parseOfferConfig, planOffers, sendDueOffers, type OfferConfig, type OfferDeps, type OfferKind, type OfferRow } from "./offers";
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

const offerVault = remember<OfferConfig | null>({ freshMs: 60_000, staleMs: 60_000 });
const offerConfig = () =>
  offerVault("config", async () => {
    const fields = await getVaultCredential("cod_offers").catch(noEntry);
    return fields && parseOfferConfig(fields);
  });

async function account(cfg: CodConfig): Promise<string> {
  const { data, error } = await db.from("wa_accounts").select("id, display_phone");
  if (error) throw new Error(`numbers: ${error.code}`);
  const found = data.find((a) => String(a.display_phone ?? "").replace(/\D/g, "") === cfg.phone);
  if (!found) throw new Error("the store's WhatsApp number is not linked");
  return found.id as string;
}

const must = <T>(r: { data: T; error: { code?: string; message: string } | null }): T => {
  if (r.error) throw new Error(`database: ${r.error.code ?? r.error.message}`);
  return r.data;
};

function deps(cfg: CodConfig): Deps {
  const orders = () => db.from("wa_cod_orders");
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

const OFFER_COLUMNS = "id, kind, status, since, contact_id, order:wa_cod_orders!inner(id, order_id, order_name, customer, total, phone, status)";

function offerDeps(cfg: CodConfig): OfferDeps {
  const offers = () => db.from("wa_cod_offers");
  const one = async (column: "id" | "wamid", value: string, contactId: string) =>
    must(await offers().select(OFFER_COLUMNS).eq(column, value).eq("contact_id", contactId).maybeSingle()) as unknown as OfferRow | null;
  const { now, sendTemplate, sendText, orderOpen, email } = deps(cfg);
  return {
    now,
    sendTemplate,
    sendText,
    orderOpen,
    email,
    add: async (orderId, contactId, kinds, start) =>
      void must(
        await offers().upsert(
          kinds.map((kind) => ({ cod_order: orderId, contact_id: contactId, kind, ...(start ? { status: "scheduled", since: start.since, due_at: start.due } : {}) })),
          { onConflict: "cod_order,kind", ignoreDuplicates: true }
        )
      ),
    async reschedule(orderId, start) {
      const rows = must(await offers().select("id, kind").eq("cod_order", orderId).in("status", ["waiting", "scheduled"]))!;
      for (const row of rows) {
        const at = start?.(row.kind as OfferKind);
        must(
          await offers()
            .update({ status: at ? "scheduled" : "waiting", since: at?.since ?? null, due_at: at?.due ?? null, updated_at: new Date().toISOString() })
            .eq("id", row.id)
            .in("status", ["waiting", "scheduled"])
        );
      }
    },
    due: async (at) => must(await offers().select(OFFER_COLUMNS).eq("status", "scheduled").lte("due_at", at.toISOString()).order("due_at").limit(50)) as unknown as OfferRow[],
    byId: (id, contactId) => one("id", id, contactId),
    byMessage: (wamid, contactId) => one("wamid", wamid, contactId),
    move: async (id, from, to) => must(await offers().update({ status: to, updated_at: new Date().toISOString() }).eq("id", id).eq("status", from).select("id"))!.length > 0,
    setWamid: async (id, wamid) => void must(await offers().update({ wamid }).eq("id", id)),
    async contact(id) {
      const c = must(await db.from("wa_contacts").select("last_inbound_at, opted_out_at, offers_stopped_at").eq("id", id).single())!;
      return { wroteAt: c.last_inbound_at as string | null, stopped: !!(c.opted_out_at || c.offers_stopped_at) };
    },
    stopOffers: async (id) =>
      void must(await db.from("wa_contacts").update({ offers_stopped_at: new Date().toISOString(), marketing_opt_in_at: null, marketing_opt_in_source: null, marketing_opt_in_by: null }).eq("id", id)),
    sendOffer: (contactId, interactive, text) => sendInteractive(contactId, interactive, text, { kind: "cod_offer" }) as Promise<{ ok: true } | { error: string }>,
  };
}

/** Offers never get in the way of the confirmation: off without their own vault entry, and an error ends here. */
async function withOffers<T>(run: (cfg: OfferConfig) => Promise<T>): Promise<T | null> {
  try {
    const cfg = await offerConfig();
    return cfg ? await run(cfg) : null;
  } catch (e) {
    log(`offers: ${e instanceof Error ? e.message : "unknown"}`);
    return null;
  }
}

/** After Shopify has its answer. Never throws. */
export async function runNewOrder(cfg: CodConfig, order: CodOrder): Promise<void> {
  try {
    if ((await startOrder(order, cfg, deps(cfg))) !== "sent") return;
  } catch (e) {
    return log(`order ${order.name}: ${e instanceof Error ? e.message : "unknown"}`);
  }
  await withOffers(async (offers) => {
    const saved = async () => must(await db.from("wa_cod_orders").select("id, contact_id, status").eq("order_id", order.id).single())!;
    const row = await saved();
    const d = offerDeps(cfg);
    await planOffers({ id: row.id, contactId: row.contact_id, phone: order.phone, products: order.products }, offers, d);
    // Confirm may have been pressed before the offers were saved, so the status is read after that.
    if ((await saved()).status === "confirmed") await orderAnswered(row.id, "confirmed", offers, d);
  });
}

/** Cancelled in Shopify: no reminder, no offer, and a later press on Confirm changes nothing. Never throws. */
export async function runCancelledOrder(orderId: string): Promise<void> {
  const { error } = await db.from("wa_cod_orders").update({ status: "closed", updated_at: new Date().toISOString() }).eq("order_id", orderId);
  if (error) log(`cancelled order: ${error.message}`);
}

/** Button presses among the messages a webhook just stored. Never throws. */
export async function runCodAnswers(messages: GuestMessage[]): Promise<void> {
  const presses = messages.filter((m) => m.type === "button" || m.type === "interactive");
  if (!presses.length) return;
  try {
    const cfg = await codConfig();
    if (!cfg) return;
    for (const m of presses) {
      const status = await answerPress(m, deps(cfg));
      await withOffers(async (offers) => {
        const d = offerDeps(cfg);
        if (!status) return answerOffer(m, offers, d);
        const wamid = (m.raw.context as { id?: string }).id!;
        const row = await deps(cfg).byMessage(wamid, m.contactId);
        if (row) await orderAnswered(row.id, status, offers, d);
      });
    }
  } catch (e) {
    log(`answer: ${e instanceof Error ? e.message : "unknown"}`);
  }
}

export async function runCodSweep() {
  const cfg = await codConfig();
  if (!cfg) return { off: 1 };
  const done = await sweepOrders(deps(cfg));
  const offers = await withOffers((o) => sendDueOffers(o, offerDeps(cfg)));
  return offers ? { ...done, offers } : done;
}
