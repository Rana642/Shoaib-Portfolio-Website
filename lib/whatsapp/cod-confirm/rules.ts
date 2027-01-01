// Rules of the cash-on-delivery confirmation, without database or network: which Shopify call is real, which order gets
// a message, what the message says and when a reminder is due. See docs/COD-CONFIRMATION.md.

import { createHmac, timingSafeEqual } from "node:crypto";
import { parseTestNumbers } from "../booking-bot/config";

export type CodConfig = {
  /** Digits of the store's WhatsApp number, already linked in ABS. */
  phone: string;
  /** The store's permanent address, like example.myshopify.com. */
  shop: string;
  /** Shopify admin > Settings > Notifications > Webhooks: the secret its calls are signed with. */
  webhookSecret: string;
  alertEmail: string;
  /** null: every customer. Otherwise only these WhatsApp numbers. */
  testNumbers: string[] | null;
  /** The Shopify app that sets the order tags. Without it the flow runs and only the tags are missing. */
  app: { id: string; secret: string } | null;
};

const digits = (s: unknown) => String(s ?? "").replace(/\D/g, "");

/** The API Vault entry "cod_confirm". Null when anything is missing or wrong: a half-filled entry must not run. */
export function parseCodConfig(f: Record<string, string>): CodConfig | null {
  const field = (name: string) => (f[name] ?? "").trim();
  const phone = digits(f.phone);
  const shop = field("shop").toLowerCase();
  const webhookSecret = field("webhook_secret");
  const alertEmail = field("alert_email");
  const everyone = field("test_numbers").toLowerCase() === "all";
  const testNumbers = everyone ? null : parseTestNumbers(field("test_numbers"));
  const [id, secret] = [field("app_client_id"), field("app_client_secret")];
  if (phone.length < 11 || !/^[a-z0-9-]+\.myshopify\.com$/.test(shop) || webhookSecret.length < 20) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(alertEmail)) return null;
  if (!everyone && !testNumbers?.length) return null; // a list we can't read must never mean "everyone"
  if (!id !== !secret) return null;
  return { phone, shop, webhookSecret, alertEmail, testNumbers, app: id ? { id, secret } : null };
}

/** Shopify signs the raw body: X-Shopify-Hmac-Sha256, base64. */
export function fromShopify(rawBody: string, header: string | null, secret: string): boolean {
  if (!header) return false;
  const expected = createHmac("sha256", secret).update(rawBody, "utf8").digest();
  const given = Buffer.from(header, "base64");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** A mobile number as WhatsApp wants it, or null. Local UAE forms (05x, 5x) get the country code. */
export function whatsAppNumber(raw: unknown): string | null {
  let d = digits(raw).replace(/^00/, "");
  if (/^9710/.test(d)) d = `971${d.slice(4)}`;
  if (/^05\d{8}$/.test(d)) d = `971${d.slice(1)}`;
  else if (/^5\d{8}$/.test(d)) d = `971${d}`;
  if (d.startsWith("971")) return /^9715\d{8}$/.test(d) ? d : null;
  return /^[1-9]\d{10,14}$/.test(d) ? d : null;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : []);
/** One line, no longer than WhatsApp's variables allow. */
const line = (v: unknown, max: number) => {
  const s = (typeof v === "string" || typeof v === "number" ? String(v) : "").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
};

/** `id`: Shopify's product, empty for a line the order form added by itself. */
export type OrderItem = { id: string; title: string; quantity: number };
export type CodOrder = { id: string; name: string; customer: string; phone: string | null; items: string; total: string; address: string; products: OrderItem[] };

/** The order number Shopify uses itself, from any order webhook. */
export function orderId(payload: unknown): string | null {
  const { id } = obj(payload);
  const text = typeof id === "number" || typeof id === "string" ? String(id) : "";
  return /^\d{5,25}$/.test(text) ? text : null;
}

/** The order in Shopify's orders/create call, or null when it isn't an open cash-on-delivery order in dirhams. */
export function codOrder(payload: unknown): CodOrder | null {
  const o = obj(payload);
  const id = orderId(payload);
  if (!id || o.cancelled_at || o.currency !== "AED") return null;
  const gateways = Array.isArray(o.payment_gateway_names) ? o.payment_gateway_names.join(" ") : "";
  if (!/cash on delivery|\bcod\b/i.test(gateways)) return null;
  const total = line(o.current_total_price ?? o.total_price, 12);
  if (!/^\d+(\.\d+)?$/.test(total)) return null;

  const ship = obj(o.shipping_address);
  const written = new Map(list(o.note_attributes).map((a) => [String(a.name ?? "").toLowerCase(), a.value]));
  const phone = [written.get("phone / whatsapp"), ship.phone, o.phone].map(whatsAppNumber).find(Boolean) ?? null;
  return {
    id,
    name: line(String(o.name ?? id).replace(/^#/, ""), 20),
    customer: line(line(ship.name ?? written.get("full name"), 80).split(" ")[0], 30) || "there",
    phone,
    items: line(list(o.line_items).map((i) => `${line(i.title, 70)} x ${Number(i.quantity) || 1}`).join(", "), 200) || "Your order",
    total,
    address: line([ship.address2, ship.address1, ship.city, ship.province].map((p) => line(p, 100)).filter(Boolean).join(", "), 200) || "Not given",
    products: list(o.line_items).map((i) => ({ id: String(i.product_id ?? ""), title: line(i.title, 100), quantity: Number(i.quantity) || 1 })),
  };
}

/** The two templates as Meta has them (approved on the store's own number). Only the inbox copy uses the text. */
export const CONFIRM_TEMPLATE = {
  name: "ah_cod_order_confirm",
  language: "en",
  category: "UTILITY",
  header: null,
  body: "Hello {{1}}, thank you for your order from A&H Store. Please confirm it so we can send it to you.\n\n*Order:* {{2}}\n*Item:* {{3}}\n*Total:* AED {{4}}, cash on delivery\n*Address:* {{5}}\n\nDelivery usually takes 2 to 3 working days. If something is wrong, reply to this message.\n\nمرحباً، شكراً لطلبك من A&H Store. تفاصيل طلبك مكتوبة أعلاه.\nالدفع نقداً عند الاستلام، ويستغرق التوصيل عادةً من يومين إلى ثلاثة أيام عمل.\nيرجى الضغط على زر التأكيد حتى نرسل طلبك. إذا كان هناك خطأ، اكتب لنا هنا.",
  footer: "A&H Store",
};
export const REMINDER_TEMPLATE = {
  name: "ah_cod_order_reminder",
  language: "en",
  category: "UTILITY",
  header: null,
  body: "Hello {{1}}, your A&H Store order {{2}} is still waiting for your confirmation. The total is AED {{3}}, cash on delivery. We will send it after you confirm.\n\nمرحباً، طلبك من A&H Store ما زال بانتظار تأكيدك. سنرسله بعد أن تضغط على زر التأكيد.",
  footer: "A&H Store",
};
export type CodTemplate = typeof CONFIRM_TEMPLATE;

export const replyText = (status: "confirmed" | "cancel_requested", o: { name: string; total: string }) =>
  status === "confirmed"
    ? `Thank you. Order ${o.name} is confirmed. Please keep AED ${o.total} ready in cash. Our delivery team may also message you for your location.\n\nشكراً لك، تم تأكيد طلبك. يرجى تجهيز المبلغ نقداً. قد يتواصل معك فريق التوصيل أيضاً لمعرفة موقعك.`
    : `We have received your request to cancel order ${o.name}. If you pressed this by mistake, reply here.\n\nوصلنا طلب إلغاء طلبك. إذا ضغطت على الزر بالخطأ، اكتب لنا هنا.`;

/** Which of our messages was answered, and with which button. Null for anything that is not a press on a template button. */
export function buttonPress(m: { type: string; raw: Record<string, unknown> }): { wamid: string; status: "confirmed" | "cancel_requested" } | null {
  if (m.type !== "button") return null;
  const wamid = obj(m.raw.context).id;
  const text = String(obj(m.raw.button).text ?? "");
  const status = /^confirm\b/i.test(text) ? "confirmed" : /^cancel\b/i.test(text) ? "cancel_requested" : null;
  return typeof wamid === "string" && wamid && status ? { wamid, status } : null;
}

export type CodStatus = "pending" | "confirmed" | "cancel_requested" | "no_answer" | "failed" | "closed";
/** What the store sees on the order in Shopify. */
export const TAGS: Partial<Record<CodStatus, string>> = { confirmed: "confirmed", cancel_requested: "cancel requested", no_answer: "no answer", failed: "whatsapp failed" };

const MIN = 60_000;
const HOUR = 60 * MIN;
export const REMIND_AFTER = 4 * HOUR;
export const GIVE_UP_AFTER = 24 * HOUR;

const dubaiHour = (at: Date) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Dubai", hour: "2-digit", hourCycle: "h23" }).format(at));
export const inHours = (at: Date, from: number, to: number) => dubaiHour(at) >= from && dubaiHour(at) < to;

type Waiting = { created_at: string; sent_at: string | null; reminded_at: string | null };
/** What an order without an answer needs now. Reminders go out from 9 am to 9 pm in the UAE. */
export function nextStep(row: Waiting, seen: { delivery: string | null; wroteAt: string | null }, now: Date): "failed" | "remind" | "give_up" | null {
  const age = (iso: string) => now.getTime() - new Date(iso).getTime();
  // The server stopped between saving the order and noting the send. The customer may have the message, so it isn't sent again.
  if (!row.sent_at) return age(row.created_at) > 10 * MIN ? "failed" : null;
  if (seen.delivery === "failed") return "failed";
  if (age(row.sent_at) >= GIVE_UP_AFTER) return "give_up";
  if (row.reminded_at || age(row.sent_at) < REMIND_AFTER) return null;
  if (seen.wroteAt && new Date(seen.wroteAt) > new Date(row.sent_at)) return null; // the customer is talking to staff
  return inHours(now, 9, 21) ? "remind" : null;
}
