// Offers after a confirmed order (docs/COD-CONFIRMATION.md): an extra item about an hour after Confirm, then the question
// whether the parcel arrived, and after "Received" a second set. Rules and steps only; index.ts brings the database.

import { parseTestNumbers } from "../booking-bot/config";
import { inHours, type CodStatus, type CodTemplate, type OrderItem } from "./rules";

/** null: every customer. Otherwise only these WhatsApp numbers, and for them without the waiting times. */
export type OfferConfig = { numbers: string[] | null };

/** The API Vault entry "cod_offers". Null when the list is missing or can't be read, which must never mean "everyone". */
export function parseOfferConfig(f: Record<string, string>): OfferConfig | null {
  const raw = (f.numbers ?? "").trim();
  if (raw.toLowerCase() === "all") return { numbers: null };
  const numbers = parseTestNumbers(raw);
  return numbers?.length ? { numbers } : null;
}
const included = (cfg: OfferConfig, phone: string | null) => !!phone && (!cfg.numbers || cfg.numbers.includes(phone));

export type OfferKind = "add_on" | "parcel" | "second";
export type OfferStatus = "waiting" | "scheduled" | "sent" | "accepted" | "declined" | "skipped" | "failed";

/** Shopify product ids. The prices are the ones shoaib and the client agreed on 31 Dec 2026. */
export const Q116 = "8962856648841";
export const POWER_BANK = "8962718564489";
const ADD_ON_PRICE = "79.99";
const POWER_BANK_PHOTO = "https://cdn.shopify.com/s/files/1/0793/9896/1289/files/WhatsAppImage2026-11-03at1.23.37AM.jpg?v=1793870742&width=800";

/** What an order can be offered. Two sets: no second-set offer. The order form can add the power bank as a line without a product. */
export function offersFor(products: OrderItem[]): OfferKind[] {
  const sets = products.filter((p) => p.id === Q116).reduce((n, p) => n + p.quantity, 0);
  if (!sets) return [];
  return [...(products.some((p) => p.id === POWER_BANK || /power ?bank/i.test(p.title)) ? [] : ["add_on" as const]), ...(sets === 1 ? ["parcel" as const] : [])];
}

const HOUR = 3_600_000;
const WAIT: Record<OfferKind, number> = { add_on: HOUR, parcel: 6 * 24 * HOUR, second: 0 };
/** UAE rule for marketing messages: 9 am to 6 pm. */
const OPEN = 9;
const CLOSE = 18;

type Button = { id: string; title: string };
const buttons = (row: string, yes: string): Button[] => [
  { id: `offer:${row}:yes`, title: yes },
  { id: `offer:${row}:no`, title: "No thanks / لا" },
  { id: `offer:${row}:stop`, title: "Stop offers / إيقاف" },
];

/** End of 10 January 2027 in the UAE. Until then the offers carry the New Year greeting and wording. */
const NEW_YEAR_ENDS = new Date("2027-01-10T20:00:00Z");
const NEW_YEAR_PHOTO = {
  add_on: "https://cdn.shopify.com/s/files/1/0793/9896/1289/files/ny27-wa-powerbank.jpg?v=1798823834",
  second: "https://cdn.shopify.com/s/files/1/0793/9896/1289/files/ny27-wa-second-q116.jpg?v=1798823834",
};

/** The WhatsApp message of an offer, and what staff read in the inbox. */
export function offerMessage(kind: "add_on" | "second", row: string, orderName: string, now: Date): { interactive: Record<string, unknown>; text: string } {
  const newYear = now < NEW_YEAR_ENDS;
  const offer =
    kind === "add_on"
      ? `Before we pack order ${orderName}: would you like a 20W mini power bank too? It is AED ${ADD_ON_PRICE} with this order, instead of AED 99.99. You pay for it in cash with the rest.\n\nقبل تجهيز طلبك رقم ${orderName}: هل تريد إضافة باور بانك صغير بقوة 20 واط؟ سعره مع هذا الطلب ${ADD_ON_PRICE} درهم بدلاً من 99.99 درهم، وتدفعه نقداً مع باقي الطلب.`
      : "If you want a second Q116 set for family or as a gift, it is AED 109.99 instead of AED 129.99. Delivery is free and you pay in cash.\n\nإذا أردت طقم سماعات Q116 ثانياً للعائلة أو كهدية، فسعره 109.99 درهم بدلاً من 129.99 درهم. التوصيل مجاني والدفع نقداً.";
  const [en, ar] = offer.split("\n\n");
  const text = newYear
    ? `🎉 Happy New Year from A&H Store! This is a New Year discount for you.\n\n${en}\n\n🎉 سنة جديدة سعيدة من A&H Store! هذا خصم رأس السنة لك.\n\n${ar}`
    : offer;
  const photo = newYear ? NEW_YEAR_PHOTO[kind] : kind === "add_on" ? POWER_BANK_PHOTO : null;
  return {
    text,
    interactive: {
      type: "button",
      ...(photo ? { header: { type: "image", image: { link: photo } } } : {}),
      body: { text },
      action: { buttons: buttons(row, kind === "add_on" ? "Add it / أضفه" : "Order one / اطلب").map((reply) => ({ type: "reply", reply })) },
    },
  };
}

/** Needs Meta's approval on the store's own account. Buttons: Received / Not yet / Problem. */
export const PARCEL_TEMPLATE: CodTemplate = {
  name: "ah_cod_parcel_received",
  language: "en",
  category: "UTILITY",
  header: null,
  body: "Hello {{1}}, has your A&H Store order {{2}} reached you? If anything is wrong, tell us here and we will help.\n\nمرحباً، هل وصلك طلبك من A&H Store؟ إذا كانت هناك أي مشكلة، اكتب لنا هنا وسنساعدك.",
  footer: "A&H Store",
};

/** The reviews part of the Q116 page (Judge.me). Only Q116 orders get the parcel question. */
const REVIEW_PAGE = "https://ahstoreae.com/products/cyxg-q116-3-in-1-wireless-earbuds-upgraded-bluetooth-3-pair-ear-clips-with-digital-case#judgeme_product_reviews";

const REPLY = {
  added: (order: string, total: string) =>
    `We have noted the power bank for order ${order}. Your new total is AED ${total}, cash on delivery. If your parcel is already packed, we will write to you here.\n\nسجلنا إضافة الباور بانك إلى طلبك رقم ${order}. المبلغ الجديد ${total} درهم نقداً عند الاستلام. إذا كان طردك قد جُهّز بالفعل، سنكتب لك هنا.`,
  second: "Thank you. Our team will write to you here to take your address and colour.\n\nشكراً لك. سيكتب لك فريقنا هنا لتأكيد العنوان واللون.",
  notAdded: (order: string) => `No problem. Order ${order} stays as it is.\n\nلا مشكلة، يبقى طلبك رقم ${order} كما هو.`,
  notSecond: "No problem. Thank you for your order.\n\nلا مشكلة، شكراً لطلبك.",
  stopped: "You will not get offers from us. We will only write to you about your orders.\n\nلن نرسل لك عروضاً. سنكتب لك بخصوص طلباتك فقط.",
  received: `Thank you for telling us. If you have a minute, please write an honest review in our store:\n${REVIEW_PAGE}\n\nشكراً لإخبارنا. إذا كان لديك دقيقة، اكتب لنا تقييماً صادقاً في متجرنا من الرابط أعلاه.`,
  trouble: "Sorry about that. Our team will check and write to you here.\n\nنعتذر عن ذلك. سيتابع فريقنا الأمر ويكتب لك هنا.",
};

/** AED amounts as Shopify writes them, added in fils. */
export const addAed = (a: string, b: string) => ((Math.round(Number(a) * 100) + Math.round(Number(b) * 100)) / 100).toFixed(2);

export type OfferRow = {
  id: string;
  kind: OfferKind;
  status: OfferStatus;
  /** When the wait began: Confirm, or "Received" for the second set. */
  since: string | null;
  contact_id: string;
  order: { id: string; order_id: string; order_name: string; customer: string; total: string; phone: string | null; status: CodStatus };
};

export interface OfferDeps {
  now(): Date;
  /** Saves the offers of an order. One that is already there stays as it is. */
  add(orderId: string, contactId: string, kinds: OfferKind[], start?: { since: string; due: string }): Promise<void>;
  /** The order's offers that haven't gone out: "waiting" without a start, "scheduled" with one. */
  reschedule(orderId: string, start: ((kind: OfferKind) => { since: string; due: string }) | null): Promise<void>;
  due(now: Date): Promise<OfferRow[]>;
  byId(id: string, contactId: string): Promise<OfferRow | null>;
  byMessage(wamid: string, contactId: string): Promise<OfferRow | null>;
  /** Changes the status only when it is still `from`. False when something else was faster. */
  move(id: string, from: OfferStatus, to: OfferStatus): Promise<boolean>;
  setWamid(id: string, wamid: string): Promise<void>;
  contact(contactId: string): Promise<{ wroteAt: string | null; stopped: boolean }>;
  stopOffers(contactId: string): Promise<void>;
  /** False when the order was cancelled or sent in Shopify. True when Shopify can't be asked. */
  orderOpen(orderId: string): Promise<boolean>;
  sendOffer(contactId: string, interactive: Record<string, unknown>, text: string): Promise<{ ok: true } | { error: string }>;
  sendTemplate(contactId: string, template: CodTemplate, values: string[]): Promise<{ wamid: string } | { error: string }>;
  sendText(contactId: string, text: string): Promise<unknown>;
  email(subject: string, text: string): Promise<void>;
}

/** A test number gets the next step at the next run. */
const start = (kind: OfferKind, cfg: OfferConfig, now: Date) => ({ since: now.toISOString(), due: new Date(now.getTime() + (cfg.numbers ? 0 : WAIT[kind])).toISOString() });

/** After the confirmation message went out. Nothing is sent before the customer confirms. */
export async function planOffers(order: { id: string; contactId: string; phone: string | null; products: OrderItem[] }, cfg: OfferConfig, d: OfferDeps): Promise<void> {
  const kinds = offersFor(order.products);
  if (kinds.length && included(cfg, order.phone)) await d.add(order.id, order.contactId, kinds);
}

/** Confirm starts the clock, Cancel stops it. */
export const orderAnswered = (orderId: string, status: CodStatus, cfg: OfferConfig, d: OfferDeps) =>
  d.reschedule(orderId, status === "confirmed" ? (kind) => start(kind, cfg, d.now()) : null);

/** Sends what is due. Each offer goes out at most once, also when a send ends without an answer. */
export async function sendDueOffers(cfg: OfferConfig, d: OfferDeps): Promise<Record<string, number>> {
  const done: Record<string, number> = {};
  const count = (what: string) => (done[what] = (done[what] ?? 0) + 1);
  if (!cfg.numbers && !inHours(d.now(), OPEN, CLOSE)) return done;
  for (const row of await d.due(d.now())) {
    try {
      const contact = await d.contact(row.contact_id);
      const talking = row.kind !== "parcel" && !!contact.wroteAt && !!row.since && new Date(contact.wroteAt) > new Date(row.since);
      // Offers that waited while the entry was off are too late now.
      const late = !row.since || d.now().getTime() - new Date(row.since).getTime() > WAIT[row.kind] + 24 * HOUR;
      const wanted = !late && included(cfg, row.order.phone) && row.order.status === "confirmed" && !contact.stopped && !talking && (row.kind !== "add_on" || (await d.orderOpen(row.order.order_id)));
      if (!wanted) {
        await d.move(row.id, "scheduled", "skipped");
        count("skipped");
        continue;
      }
      if (!(await d.move(row.id, "scheduled", "sent"))) continue;
      let sent: { ok: true } | { wamid: string } | { error: string };
      if (row.kind === "parcel") {
        sent = await d.sendTemplate(row.contact_id, PARCEL_TEMPLATE, [row.order.customer, row.order.order_name]);
        if ("wamid" in sent) await d.setWamid(row.id, sent.wamid);
      } else {
        const message = offerMessage(row.kind, row.id, row.order.order_name, d.now());
        sent = await d.sendOffer(row.contact_id, message.interactive, message.text);
      }
      if ("error" in sent) {
        console.error("[cod-offers]", row.kind, row.order.order_name, sent.error);
        await d.move(row.id, "sent", "failed");
      }
      count("error" in sent ? "failed" : row.kind);
    } catch (error) {
      console.error("[cod-offers] sweep", row.order.order_name, error instanceof Error ? error.message : "unknown");
      count("errors");
    }
  }
  return done;
}

type Press = { type: string; contactId: string; raw: Record<string, unknown> };
const field = (o: unknown, key: string): unknown => (o && typeof o === "object" ? (o as Record<string, unknown>)[key] : undefined);

/** A press on one of our offers, by the id we gave the button. */
export function offerPress(m: Pick<Press, "type" | "raw">): { row: string; answer: "yes" | "no" | "stop" } | null {
  if (m.type !== "interactive") return null;
  const id = String(field(field(m.raw.interactive, "button_reply"), "id") ?? "");
  const [, row, answer] = /^offer:([0-9a-f-]{36}):(yes|no|stop)$/.exec(id) ?? [];
  return row ? { row, answer: answer as "yes" | "no" | "stop" } : null;
}

/** A press on the parcel question. */
export function parcelPress(m: Pick<Press, "type" | "raw">): { wamid: string; answer: "received" | "not yet" | "problem" } | null {
  if (m.type !== "button") return null;
  const wamid = field(m.raw.context, "id");
  const answer = /^(received|not yet|problem)\b/i.exec(String(field(m.raw.button, "text") ?? ""))?.[1].toLowerCase();
  return typeof wamid === "string" && wamid && answer ? { wamid, answer: answer as "received" | "not yet" | "problem" } : null;
}

const who = (o: OfferRow["order"]) => [`Order: ${o.order_name}`, `Naam: ${o.customer}`, ...(o.phone ? [`Phone: +${o.phone}`, `Chat: https://wa.me/${o.phone}`] : [])].join("\n");

export async function answerOffer(m: Press, cfg: OfferConfig, d: OfferDeps): Promise<void> {
  const parcel = parcelPress(m);
  if (parcel) return answerParcel(parcel, m.contactId, cfg, d);
  const press = offerPress(m);
  const row = press && (await d.byId(press.row, m.contactId));
  if (!row || !["sent", "accepted", "declined"].includes(row.status)) return;
  const o = row.order;

  if (press.answer === "stop") {
    await d.stopOffers(m.contactId);
    await d.move(row.id, "sent", "declined");
    await d.sendText(m.contactId, REPLY.stopped);
    return;
  }
  const next = press.answer === "yes" ? "accepted" : "declined";
  if (row.status === next || !(await d.move(row.id, row.status, next))) return;

  if (next === "declined") {
    await d.sendText(m.contactId, row.kind === "add_on" ? REPLY.notAdded(o.order_name) : REPLY.notSecond);
    if (row.status === "accepted") await d.email(`Order ${o.order_name}: customer ne offer wapas le liya`, `Pehle haan kaha tha, ab "No thanks" dabaya hai.\n\n${who(o)}`);
    return;
  }
  if (row.kind === "second") {
    await d.email(`Naya order: dosra Q116 set, AED 109.99 (order ${o.order_name})`, `Customer ko dosra Q116 set AED 109.99 mein chahiye. Chat mein address aur colour pooch kar Shopify mein naya order banayein.\n\n${who(o)}`);
    await d.sendText(m.contactId, REPLY.second);
    return;
  }
  if (o.status !== "confirmed") {
    await d.email(`Order ${o.order_name}: offer par haan, lekin order confirm nahi`, `Customer ne power bank ke liye haan kaha, lekin order cancel hai (WhatsApp par Cancel dabaya ya Shopify mein cancel hua). Chat mein pooch lein.\n\n${who(o)}`);
    await d.sendText(m.contactId, REPLY.trouble);
    return;
  }
  const total = addAed(o.total, ADD_ON_PRICE);
  await d.email(`Order ${o.order_name}: power bank bhi daalein, naya total AED ${total}`, `Customer ne offer par haan kaha. Shopify mein order Edit kar ke 20W power bank AED ${ADD_ON_PRICE} par daalein aur supplier ko batayein. Parcel nikal chuka ho to customer ko chat mein likhein.\n\n${who(o)}`);
  await d.sendText(m.contactId, REPLY.added(o.order_name, total));
}

async function answerParcel(press: NonNullable<ReturnType<typeof parcelPress>>, contactId: string, cfg: OfferConfig, d: OfferDeps): Promise<void> {
  const row = await d.byMessage(press.wamid, contactId);
  if (!row || row.kind !== "parcel") return;
  const next = press.answer === "received" ? "accepted" : "declined";
  if (row.status === next || !(await d.move(row.id, row.status, next))) return;
  if (next === "declined") {
    await d.email(`Order ${row.order.order_name}: ${press.answer === "problem" ? "customer ko masla hai" : "parcel nahi mila"}`, `Customer ne "${press.answer}" dabaya. Chat mein jawab dein.\n\n${who(row.order)}`);
    await d.sendText(contactId, REPLY.trouble);
    return;
  }
  await d.sendText(contactId, REPLY.received);
  const { since, due } = start("second", cfg, d.now());
  if (included(cfg, row.order.phone)) await d.add(row.order.id, contactId, ["second"], { since, due });
}
