import assert from "node:assert/strict";
import { test } from "node:test";
import { answerPress, startOrder, sweepOrders, type CodRow, type Deps } from "./flow";
import type { CodOrder } from "./rules";

const ORDER: CodOrder = { id: "80001", name: "1008", customer: "Sara", phone: "971501234567", items: "Q116 x 1", total: "129.99", address: "Dubai", products: [] };
const everyone = { testNumbers: null };

function store(over: Partial<Deps> = {}) {
  let now = new Date("2026-12-28T06:00:00Z");
  const rows: (CodRow & { reminder_wamid?: string })[] = [];
  const out = { templates: [] as string[], texts: [] as string[], tags: [] as string[], mails: [] as string[] };
  const row = (id: string) => rows.find((r) => r.id === id)!;
  const d: Deps = {
    now: () => now,
    async create(o, contact_id) {
      if (rows.some((r) => r.order_id === o.id)) return null;
      rows.push({ id: `r${rows.length}`, order_id: o.id, order_name: o.name, customer: o.customer, total: o.total, phone: o.phone, contact_id, status: "pending", wamid: null, sent_at: null, reminded_at: null, created_at: now.toISOString() });
      return { ...rows.at(-1)! };
    },
    waiting: async () => rows.filter((r) => r.status === "pending").map((r) => ({ ...r })),
    byMessage: async (w, c) => { const r = rows.find((x) => (x.wamid === w || x.reminder_wamid === w) && x.contact_id === c); return r ? { ...r } : null; },
    update: async (id, patch) => void Object.assign(row(id), patch),
    move: async (id, from, to) => row(id).status === from && ((row(id).status = to), true),
    claimReminder: async (id) => !row(id).reminded_at && ((row(id).reminded_at = now.toISOString()), true),
    contact: async () => "c1",
    allow: async () => true,
    sendTemplate: async (_c, t) => (out.templates.push(t.name), { wamid: `w${out.templates.length}` }),
    sendText: async (_c, text) => (out.texts.push(text), {}),
    seen: async () => ({ delivery: "delivered", wroteAt: null }),
    orderOpen: async () => true,
    tag: async (_id, add) => (out.tags.push(add), null),
    email: async (subject) => void out.mails.push(subject),
    ...over,
  };
  return { d, rows, out, later: (hours: number) => (now = new Date(now.getTime() + hours * 3_600_000)) };
}
const press = (text: string, wamid = "w1", contactId = "c1") => ({ type: "button", contactId, raw: { button: { text }, context: { id: wamid } } });

test("Shopify calling twice sends one message", async () => {
  const s = store();
  assert.equal(await startOrder(ORDER, everyone, s.d), "sent");
  assert.equal(await startOrder(ORDER, everyone, s.d), "known");
  assert.equal(s.out.templates.length, 1);
});

test("in a test only the listed numbers get anything", async () => {
  const s = store();
  assert.equal(await startOrder(ORDER, { testNumbers: ["923001234567"] }, s.d), "skipped");
  assert.equal(await startOrder({ ...ORDER, phone: null }, { testNumbers: ["923001234567"] }, s.d), "skipped");
  assert.deepEqual([s.rows.length, s.out.templates.length, s.out.mails.length], [0, 0, 0]);
});

test("a bad number, too many orders or a refused send ends in a call-the-customer email", async () => {
  for (const [order, over] of [[{ ...ORDER, phone: null }, {}], [ORDER, { allow: async () => false }], [ORDER, { sendTemplate: async () => ({ error: "no" }) }]] as [CodOrder, Partial<Deps>][]) {
    const s = store(over);
    assert.equal(await startOrder(order, everyone, s.d), "failed");
    assert.deepEqual([s.rows[0].status, s.out.tags, s.out.mails.length], ["failed", ["whatsapp failed"], 1]);
  }
});

test("Confirm tags once; a second press changes nothing", async () => {
  const s = store();
  await startOrder(ORDER, everyone, s.d);
  assert.equal(await answerPress(press("Confirm / تأكيد"), s.d), "confirmed");
  assert.equal(await answerPress(press("Confirm / تأكيد"), s.d), null);
  assert.deepEqual([s.out.tags, s.out.texts.length, s.out.mails.length], [["confirmed"], 1, 0]);
});

test("Cancel tells the store, and Confirm after it puts it right", async () => {
  const s = store();
  await startOrder(ORDER, everyone, s.d);
  await answerPress(press("Cancel / إلغاء"), s.d);
  await answerPress(press("Confirm / تأكيد"), s.d);
  assert.deepEqual([s.out.tags, s.out.mails.length], [["cancel requested", "confirmed"], 2]);
});

test("a press on another customer's or an unknown message does nothing", async () => {
  const s = store();
  await startOrder(ORDER, everyone, s.d);
  assert.equal(await answerPress(press("Confirm", "w1", "c2"), s.d), null);
  assert.equal(await answerPress(press("Confirm", "other"), s.d), null);
  assert.equal(s.rows[0].status, "pending");
});

test("one reminder, its button works, and after a day one email", async () => {
  const s = store();
  await startOrder(ORDER, everyone, s.d);
  s.later(4.5);
  await sweepOrders(s.d);
  await sweepOrders(s.d);
  assert.deepEqual(s.out.templates, ["ah_cod_order_confirm", "ah_cod_order_reminder"]);
  s.later(20);
  await sweepOrders(s.d);
  await sweepOrders(s.d);
  assert.deepEqual([s.rows[0].status, s.out.tags, s.out.mails.length], ["no_answer", ["no answer"], 1]);
  assert.equal(await answerPress(press("Confirm", "w2"), s.d), "confirmed");
});

test("an order cancelled or sent in Shopify is left alone", async () => {
  const s = store({ orderOpen: async () => false });
  await startOrder(ORDER, everyone, s.d);
  s.later(5);
  await sweepOrders(s.d);
  assert.deepEqual([s.rows[0].status, s.out.templates.length, s.out.mails.length], ["closed", 1, 0]);
});

test("a tag that could not be set is reported", async () => {
  const s = store({ tag: async () => "Shopify answered 401" });
  await startOrder(ORDER, everyone, s.d);
  await answerPress(press("Confirm"), s.d);
  assert.equal(s.out.mails.length, 1);
});
