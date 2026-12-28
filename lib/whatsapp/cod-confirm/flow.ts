// The steps of the cash-on-delivery confirmation. Database, WhatsApp, Shopify and email come in as Deps, so the order of
// things (save first, send once, never send again when unsure) is tested without them.

import { buttonPress, CONFIRM_TEMPLATE, nextStep, REMINDER_TEMPLATE, replyText, TAGS, type CodConfig, type CodOrder, type CodStatus, type CodTemplate } from "./rules";

export type CodRow = {
  id: string;
  order_id: string;
  order_name: string;
  customer: string;
  total: string;
  phone: string | null;
  contact_id: string | null;
  status: CodStatus;
  wamid: string | null;
  sent_at: string | null;
  reminded_at: string | null;
  created_at: string;
};

export interface Deps {
  now(): Date;
  /** Null when the order is already saved: Shopify may call twice. */
  create(order: CodOrder, contactId: string | null): Promise<CodRow | null>;
  waiting(): Promise<CodRow[]>;
  byMessage(wamid: string, contactId: string): Promise<CodRow | null>;
  update(id: string, patch: Partial<CodRow> & { reminder_wamid?: string }): Promise<void>;
  /** Changes the status only when it is still `from`. False when something else was faster. */
  move(id: string, from: CodStatus, to: CodStatus): Promise<boolean>;
  /** Marks the reminder as used. False when another run has done it. */
  claimReminder(id: string): Promise<boolean>;
  contact(phone: string, name: string): Promise<string>;
  /** Too many messages to one number today: somebody may be ordering with another person's number. */
  allow(phone: string): Promise<boolean>;
  sendTemplate(contactId: string, template: CodTemplate, values: string[]): Promise<{ wamid: string } | { error: string }>;
  sendText(contactId: string, text: string): Promise<unknown>;
  /** What became of our last message, and when the customer last wrote. */
  seen(row: CodRow): Promise<{ delivery: string | null; wroteAt: string | null }>;
  /** False when the order was cancelled or sent in Shopify. True when Shopify can't be asked. */
  orderOpen(orderId: string): Promise<boolean>;
  tag(orderId: string, add: string, remove: string[]): Promise<string | null>;
  email(subject: string, text: string): Promise<void>;
}

const who = (r: { order_name: string; customer: string; total: string; phone: string | null }) =>
  [`Order: ${r.order_name}`, `Naam: ${r.customer}`, `Total: AED ${r.total}`, r.phone ? `Phone: +${r.phone}\nChat: https://wa.me/${r.phone}` : "Phone: order mein sahi mobile number nahi hai"].join("\n");

async function finish(row: CodRow, status: CodStatus, d: Deps, mail?: { subject: string; text: string }) {
  const tag = TAGS[status];
  const problem = tag ? await d.tag(row.order_id, tag, Object.values(TAGS).filter((t) => t !== tag)) : null;
  const note = problem ? `\n\nShopify par "${tag}" ka tag nahi lag saka: ${problem}` : "";
  if (mail) await d.email(mail.subject, `${mail.text}\n\n${who(row)}${note}`);
  else if (problem) await d.email(`Order ${row.order_name}: tag nahi laga`, `${who(row)}${note}`);
}

const fail = async (row: CodRow, why: string, d: Deps) => {
  if (!(await d.move(row.id, "pending", "failed"))) return;
  await finish(row, "failed", d, { subject: `Order ${row.order_name}: customer ko call karein`, text: `WhatsApp par confirmation nahi ho saki. Wajah: ${why}` });
};

/** A new order. Returns at once when it isn't ours to message. */
export async function startOrder(order: CodOrder, cfg: Pick<CodConfig, "testNumbers">, d: Deps): Promise<"skipped" | "known" | "sent" | "failed"> {
  if (cfg.testNumbers && !(order.phone && cfg.testNumbers.includes(order.phone))) return "skipped";
  const contactId = order.phone ? await d.contact(order.phone, order.customer) : null;
  const row = await d.create(order, contactId);
  if (!row) return "known";
  if (!order.phone || !contactId) return await fail(row, "order mein sahi mobile number nahi hai", d), "failed";
  if (!(await d.allow(order.phone))) return await fail(row, "is number par aaj bohot se orders aaye hain", d), "failed";
  const sent = await d.sendTemplate(contactId, CONFIRM_TEMPLATE, [order.customer, order.name, order.items, order.total, order.address]);
  if ("error" in sent) return await fail(row, sent.error, d), "failed";
  await d.update(row.id, { wamid: sent.wamid, sent_at: d.now().toISOString() });
  return "sent";
}

/** The customer pressed Confirm or Cancel. The last press counts, so a wrong Cancel can be put right with Confirm. */
export async function answerPress(m: { type: string; contactId: string; raw: Record<string, unknown> }, d: Deps): Promise<CodStatus | null> {
  const press = buttonPress(m);
  if (!press) return null;
  const row = await d.byMessage(press.wamid, m.contactId);
  if (!row || row.status === "closed" || row.status === press.status) return null;
  if (!(await d.move(row.id, row.status, press.status))) return null;
  await d.sendText(m.contactId, replyText(press.status, { name: row.order_name, total: row.total }));
  const mail =
    press.status === "cancel_requested"
      ? { subject: `Order ${row.order_name}: customer cancel karna chahta hai`, text: "Customer ne WhatsApp par Cancel dabaya. Order khud cancel nahi hua, Shopify mein dekh lein." }
      : row.status === "cancel_requested"
        ? { subject: `Order ${row.order_name}: customer ne ab confirm kar diya`, text: "Pehle Cancel dabaya tha, ab Confirm dabaya hai." }
        : undefined;
  await finish(row, press.status, d, mail);
  return press.status;
}

/** Reminders, unanswered orders and messages that never arrived. Runs every 15 minutes. */
export async function sweepOrders(d: Deps): Promise<Record<string, number>> {
  const done: Record<string, number> = {};
  for (const row of await d.waiting()) {
    try {
      const step = nextStep(row, await d.seen(row), d.now());
      if (!step) continue;
      if (!(await d.orderOpen(row.order_id))) {
        await d.move(row.id, "pending", "closed");
        done.closed = (done.closed ?? 0) + 1;
        continue;
      }
      if (step === "failed") await fail(row, row.sent_at ? "message customer tak nahi pohancha" : "message ka pata nahi chala ke gaya ya nahi", d);
      if (step === "give_up" && (await d.move(row.id, "pending", "no_answer")))
        await finish(row, "no_answer", d, { subject: `Order ${row.order_name}: jawab nahi aaya, call karein`, text: "Customer ne WhatsApp par Confirm ya Cancel nahi dabaya." });
      if (step === "remind" && row.contact_id && (await d.claimReminder(row.id))) {
        const sent = await d.sendTemplate(row.contact_id, REMINDER_TEMPLATE, [row.customer, row.order_name, row.total]);
        // A reminder that fails isn't tried again: the order gets its "no answer" email a day after the first message.
        if ("wamid" in sent) await d.update(row.id, { reminder_wamid: sent.wamid });
      }
      done[step] = (done[step] ?? 0) + 1;
    } catch (error) {
      console.error("[cod-confirm] sweep", row.order_name, error instanceof Error ? error.message : "unknown");
      done.errors = (done.errors ?? 0) + 1;
    }
  }
  return done;
}
