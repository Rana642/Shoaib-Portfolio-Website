import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { fillVars, countVars } from "../template-shared";
import { buttonPress, codOrder, CONFIRM_TEMPLATE, fromShopify, nextStep, orderId, parseCodConfig, REMINDER_TEMPLATE, whatsAppNumber } from "./rules";

const FIELDS = { phone: "+971 50 000 0001", shop: "example.myshopify.com", webhook_secret: "s".repeat(32), alert_email: "a@example.com", test_numbers: "0300 1234567" };

test("a complete vault entry is read, with or without the tag app", () => {
  const cfg = parseCodConfig(FIELDS)!;
  assert.deepEqual([cfg.phone, cfg.testNumbers, cfg.app], ["971500000001", ["923001234567"], null]);
  assert.equal(parseCodConfig({ ...FIELDS, test_numbers: "all" })!.testNumbers, null);
  assert.deepEqual(parseCodConfig({ ...FIELDS, app_client_id: "i", app_client_secret: "x" })!.app, { id: "i", secret: "x" });
});

test("a half-filled or wrong entry keeps it off", () => {
  for (const bad of [{ phone: "" }, { shop: "example.com" }, { shop: "evil.com/x.myshopify.com" }, { webhook_secret: "" }, { alert_email: "a" }, { test_numbers: "" }, { test_numbers: "abc" }, { app_client_id: "i" }] as Record<string, string>[])
    assert.equal(parseCodConfig({ ...FIELDS, ...bad }), null, JSON.stringify(bad));
});

test("only a body signed with the store's secret is accepted", () => {
  const sign = (body: string, key: string) => createHmac("sha256", key).update(body).digest("base64");
  assert.ok(fromShopify("{}", sign("{}", "k"), "k"));
  for (const header of [null, "", "x", sign("{} ", "k"), sign("{}", "other")]) assert.equal(fromShopify("{}", header, "k"), false);
});

test("phone numbers", () => {
  for (const s of ["+971501234567", "00971501234567", "971 50 123 4567", "0501234567", "501234567", "+9710501234567"]) assert.equal(whatsAppNumber(s), "971501234567", s);
  assert.equal(whatsAppNumber("+923001234567"), "923001234567");
  for (const s of ["", null, "+97141234567", "+97150123", "12345"]) assert.equal(whatsAppNumber(s), null, String(s));
});

const ORDER = {
  id: 8000000000001, name: "#1008", currency: "AED", current_total_price: "129.99", cancelled_at: null,
  payment_gateway_names: ["Cash on Delivery (COD)"],
  note_attributes: [{ name: "Phone / WhatsApp", value: "+971501234567" }],
  shipping_address: { name: "Sara Khan", phone: "+971509999999", address1: "Al Noor\nBuilding", address2: "601", city: "Al Zahiya", province: "Abu Dhabi" },
  line_items: [{ product_id: 8962856648841, title: "Q116 earbuds", quantity: 2 }],
};

test("a COD order becomes the message's values", () => {
  const o = codOrder(ORDER)!;
  assert.deepEqual(o, { id: "8000000000001", name: "1008", customer: "Sara", phone: "971501234567", items: "Q116 earbuds x 2", total: "129.99", address: "601, Al Noor Building, Al Zahiya, Abu Dhabi", products: [{ id: "8962856648841", title: "Q116 earbuds", quantity: 2 }] });
  const values = [o.customer, o.name, o.items, o.total, o.address];
  assert.equal(countVars(CONFIRM_TEMPLATE.body), values.length);
  assert.doesNotMatch(fillVars(CONFIRM_TEMPLATE.body, values), /\{\{/);
  assert.equal(countVars(REMINDER_TEMPLATE.body), 3);
});

test("no message for paid, cancelled or foreign-currency orders; missing details don't break it", () => {
  for (const change of [{ payment_gateway_names: ["Bank Deposit"] }, { payment_gateway_names: [] }, { cancelled_at: "2026-12-28" }, { currency: "USD" }, { current_total_price: null }, { id: "x" }])
    assert.equal(codOrder({ ...ORDER, ...change }), null, JSON.stringify(change));
  assert.equal(codOrder(null), null);
  const bare = codOrder({ ...ORDER, note_attributes: null, shipping_address: null, line_items: null })!;
  assert.deepEqual([bare.phone, bare.customer, bare.address], [null, "there", "Not given"]);
});

test("the longest possible message stays under WhatsApp's 1,024 characters", () => {
  const long = "x".repeat(900);
  const o = codOrder({ ...ORDER, name: long, shipping_address: { name: long, address1: long, address2: long, city: long }, line_items: Array(9).fill({ title: long, quantity: 1 }) })!;
  assert.ok(fillVars(CONFIRM_TEMPLATE.body, [o.customer, o.name, o.items, o.total, o.address]).length <= 1024);
});

test("button presses", () => {
  const raw = (text: string) => ({ button: { text }, context: { id: "wamid.1" } });
  assert.deepEqual(buttonPress({ type: "button", raw: raw("Confirm / تأكيد") }), { wamid: "wamid.1", status: "confirmed" });
  assert.equal(buttonPress({ type: "button", raw: raw("Cancel / إلغاء") })?.status, "cancel_requested");
  assert.equal(buttonPress({ type: "button", raw: raw("Book") }), null);
  assert.equal(buttonPress({ type: "button", raw: { button: { text: "Confirm" } } }), null);
  assert.equal(buttonPress({ type: "text", raw: raw("Confirm") }), null);
});

test("what an unanswered order needs", () => {
  const at = (h: number) => new Date(Date.UTC(2026, 11, 28, h)); // Dubai is 4 hours ahead
  const row = { created_at: at(6).toISOString(), sent_at: at(6).toISOString(), reminded_at: null };
  const quiet = { delivery: "delivered", wroteAt: null };
  assert.equal(nextStep(row, quiet, at(9)), null);
  assert.equal(nextStep(row, quiet, at(10)), "remind");
  assert.equal(nextStep(row, quiet, at(17)), null, "9 pm in Dubai");
  assert.equal(nextStep({ ...row, reminded_at: at(10).toISOString() }, quiet, at(11)), null);
  assert.equal(nextStep(row, { ...quiet, wroteAt: at(7).toISOString() }, at(10)), null);
  assert.equal(nextStep(row, quiet, at(30)), "give_up");
  assert.equal(nextStep(row, { ...quiet, delivery: "failed" }, at(7)), "failed");
  assert.equal(nextStep({ ...row, sent_at: null }, quiet, new Date(at(6).getTime() + 60_000)), null);
  assert.equal(nextStep({ ...row, sent_at: null }, quiet, at(7)), "failed");
});

test("the order number of a cancellation, or nothing", () => {
  assert.equal(orderId({ id: 8074277159049, cancelled_at: "2027-01-01T12:48:34Z" }), "8074277159049");
  for (const bad of [null, [], {}, { id: "1 or 1" }, { id: 12 }, { id: { a: 1 } }]) assert.equal(orderId(bad), null);
});
