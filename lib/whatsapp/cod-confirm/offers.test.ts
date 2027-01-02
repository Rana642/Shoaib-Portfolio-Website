import assert from "node:assert/strict";
import { test } from "node:test";
import { countVars } from "../template-shared";
import { addAed, answerOffer, offerMessage, offerPress, offersFor, orderAnswered, PARCEL_TEMPLATE, parseOfferConfig, planOffers, POWER_BANK, Q116, sendDueOffers, type OfferDeps, type OfferRow } from "./offers";

const ALL = { numbers: null };
const PHONE = "971501234567";
const item = (id: string, quantity = 1, title = "") => ({ id, title, quantity });
const ONE_SET = [item(Q116)];

function store(over: Partial<OfferDeps> = {}) {
  let now = new Date("2027-01-28T06:00:00Z"); // 10 am in Dubai
  const order: OfferRow["order"] = { id: "o1", order_id: "80001", order_name: "1008", customer: "Sara", total: "129.99", phone: PHONE, status: "confirmed" };
  const rows: (OfferRow & { due: string | null; wamid?: string })[] = [];
  const contact = { wroteAt: null as string | null, stopped: false };
  const out = { sent: [] as string[], texts: [] as string[], mails: [] as string[] };
  const row = (id: string) => rows.find((r) => r.id === id)!;
  const d: OfferDeps = {
    now: () => now,
    async add(_o, contact_id, kinds, start) {
      for (const kind of kinds)
        if (!rows.some((r) => r.kind === kind))
          rows.push({ id: `00000000-0000-4000-8000-00000000000${rows.length}`, kind, status: start ? "scheduled" : "waiting", since: start?.since ?? null, due: start?.due ?? null, contact_id, order });
    },
    async reschedule(_o, start) {
      for (const r of rows.filter((x) => x.status === "waiting" || x.status === "scheduled")) {
        const at = start?.(r.kind);
        Object.assign(r, { status: at ? "scheduled" : "waiting", since: at?.since ?? null, due: at?.due ?? null });
      }
    },
    due: async (at) => rows.filter((r) => r.status === "scheduled" && new Date(r.due!) <= at).map((r) => ({ ...r })),
    byId: async (id, c) => { const r = rows.find((x) => x.id === id && x.contact_id === c); return r ? { ...r } : null; },
    byMessage: async (w, c) => { const r = rows.find((x) => x.wamid === w && x.contact_id === c); return r ? { ...r } : null; },
    move: async (id, from, to) => row(id).status === from && ((row(id).status = to), true),
    setWamid: async (id, wamid) => void (row(id).wamid = wamid),
    contact: async () => ({ ...contact }),
    stopOffers: async () => void (contact.stopped = true),
    orderOpen: async () => true,
    sendOffer: async (_c, _i, text) => (out.sent.push(text.slice(0, 6)), { ok: true }),
    sendTemplate: async (_c, t) => (out.sent.push(t.name), { wamid: `w${out.sent.length}` }),
    sendText: async (_c, text) => void out.texts.push(text),
    email: async (subject) => void out.mails.push(subject),
    ...over,
  };
  const confirmed = async (cfg: { numbers: string[] | null } = ALL) => {
    await planOffers({ id: "o1", contactId: "c1", phone: PHONE, products: ONE_SET }, cfg, d);
    await orderAnswered("o1", "confirmed", cfg, d);
  };
  return { d, rows, order, contact, out, confirmed, later: (hours: number) => (now = new Date(now.getTime() + hours * 3_600_000)), now: () => now };
}
const press = (row: string, answer: string, contactId = "c1") => ({ type: "interactive", contactId, raw: { interactive: { button_reply: { id: `offer:${row}:${answer}` } } } });
const parcel = (text: string, wamid: string, contactId = "c1") => ({ type: "button", contactId, raw: { button: { text }, context: { id: wamid } } });

test("a missing or unreadable list never means every customer", () => {
  for (const numbers of [undefined, "", "  ", "abc", "everyone"]) assert.equal(parseOfferConfig(numbers === undefined ? {} : { numbers }), null, String(numbers));
  assert.deepEqual(parseOfferConfig({ numbers: " ALL " }), ALL);
  assert.deepEqual(parseOfferConfig({ numbers: "+971 50 123 4567" }), { numbers: [PHONE] });
});

test("which orders get which offers", () => {
  assert.deepEqual(offersFor([item("8941893189769")]), [], "the Mat is on hold");
  assert.deepEqual(offersFor(ONE_SET), ["add_on", "parcel"]);
  assert.deepEqual(offersFor([...ONE_SET, item(POWER_BANK)]), ["parcel"]);
  assert.deepEqual(offersFor([...ONE_SET, item("", 1, "20W mini power bank")]), ["parcel"], "added by the order form");
  assert.deepEqual(offersFor([item(Q116, 2)]), ["add_on"]);
});

test("messages fit WhatsApp's limits", () => {
  const row = "00000000-0000-4000-8000-000000000001";
  for (const kind of ["add_on", "second"] as const) {
    const after = offerMessage(kind, row, "1012", new Date("2027-01-10T20:00:00Z")).text;
    assert.doesNotMatch(after, /New Year|رأس السنة/);
    const { interactive, text } = offerMessage(kind, row, "x".repeat(20), new Date("2027-01-10T19:59:00Z"));
    assert.match(text, /New Year discount[^]*رأس السنة/);
    const { buttons } = interactive.action as { buttons: { reply: { id: string; title: string } }[] };
    assert.ok(text.length <= 1024);
    assert.equal(buttons.length, 3);
    for (const b of buttons) assert.ok(b.reply.title.length <= 20 && offerPress({ type: "interactive", raw: { interactive: { button_reply: b.reply } } }));
  }
  assert.equal(countVars(PARCEL_TEMPLATE.body), 2);
  assert.equal(addAed("129.99", "79.99"), "209.98");
});

test("nothing before Confirm, the first offer an hour later, once", async () => {
  const s = store();
  await planOffers({ id: "o1", contactId: "c1", phone: PHONE, products: ONE_SET }, ALL, s.d);
  s.later(2);
  await sendDueOffers(ALL, s.d);
  assert.deepEqual(s.out.sent, []);
  await orderAnswered("o1", "confirmed", ALL, s.d);
  s.later(0.5);
  await sendDueOffers(ALL, s.d);
  assert.deepEqual(s.out.sent, []);
  s.later(0.5);
  await sendDueOffers(ALL, s.d);
  await sendDueOffers(ALL, s.d);
  assert.deepEqual(s.out.sent, ["Before"]);
});

test("outside 9 am to 6 pm it waits for the morning", async () => {
  const s = store();
  s.later(7.5); // 5:30 pm
  await s.confirmed();
  s.later(1);
  await sendDueOffers(ALL, s.d);
  assert.deepEqual(s.out.sent, []);
  s.later(14.5); // 9 am
  await sendDueOffers(ALL, s.d);
  assert.deepEqual(s.out.sent, ["Before"]);
});

test("no offer after Cancel, a chat message, Stop offers, or when Shopify has closed the order", async () => {
  const cancelled = store();
  await cancelled.confirmed();
  await orderAnswered("o1", "cancel_requested", ALL, cancelled.d);
  const talking = store();
  await talking.confirmed();
  talking.later(0.2);
  talking.contact.wroteAt = talking.now().toISOString();
  const stopped = store();
  await stopped.confirmed();
  stopped.contact.stopped = true;
  const closed = store({ orderOpen: async () => false });
  await closed.confirmed();
  const webhook = store();
  await webhook.confirmed();
  webhook.order.status = "closed";
  for (const s of [cancelled, talking, stopped, closed, webhook]) {
    s.later(2);
    await sendDueOffers(ALL, s.d);
    assert.deepEqual(s.out.sent, []);
  }
});

test("with a list, only its numbers get offers, and at once", async () => {
  const other = store();
  await other.confirmed({ numbers: ["923001234567"] });
  assert.equal(other.rows.length, 0);
  const s = store();
  s.later(12); // 10 pm
  await s.confirmed({ numbers: [PHONE] });
  await sendDueOffers({ numbers: [PHONE] }, s.d);
  assert.deepEqual(s.out.sent, ["Before", "ah_cod_parcel_received"]);
  const removed = store();
  await removed.confirmed();
  removed.later(2);
  await sendDueOffers({ numbers: ["923001234567"] }, removed.d);
  assert.deepEqual(removed.out.sent, [], "taken off the list before the send");
});

test("yes, twice, then no", async () => {
  const s = store();
  await s.confirmed();
  const id = s.rows[0].id;
  await answerOffer(press(id, "yes"), ALL, s.d);
  assert.equal(s.out.texts.length, 0, "not sent yet");
  s.later(1);
  await sendDueOffers(ALL, s.d);
  await answerOffer(press(id, "yes", "c2"), ALL, s.d);
  assert.equal(s.out.texts.length, 0, "another customer's button");
  await answerOffer(press(id, "yes"), ALL, s.d);
  await answerOffer(press(id, "yes"), ALL, s.d);
  assert.equal(s.out.texts.length, 1);
  assert.match(s.out.texts[0], /AED 209\.98/);
  assert.match(s.out.mails[0], /209\.98/);
  await answerOffer(press(id, "no"), ALL, s.d);
  assert.deepEqual([s.rows[0].status, s.out.texts.length, s.out.mails.length], ["declined", 2, 2]);
});

test("a yes on an order that was cancelled meanwhile promises nothing", async () => {
  const s = store();
  await s.confirmed();
  s.later(1);
  await sendDueOffers(ALL, s.d);
  s.order.status = "cancel_requested";
  await answerOffer(press(s.rows[0].id, "yes"), ALL, s.d);
  assert.doesNotMatch(s.out.texts[0], /noted/);
  assert.equal(s.out.mails.length, 1);
});

test("Stop offers ends the later steps too", async () => {
  const s = store();
  await s.confirmed();
  s.later(1);
  await sendDueOffers(ALL, s.d);
  await answerOffer(press(s.rows[0].id, "stop"), ALL, s.d);
  s.later(6 * 24);
  await sendDueOffers(ALL, s.d);
  assert.deepEqual(s.out.sent, ["Before"]);
});

test("the second set comes only after Received", async () => {
  for (const [text, mails, sent] of [["Received / استلمته", 0, 3], ["Not yet / لم يصل", 1, 2], ["Problem / مشكلة", 1, 2]] as const) {
    const s = store();
    await s.confirmed();
    s.later(1);
    await sendDueOffers(ALL, s.d);
    s.later(6 * 24);
    await sendDueOffers(ALL, s.d);
    const { wamid } = s.rows.find((r) => r.kind === "parcel")!;
    await answerOffer(parcel(text, wamid!, "c2"), ALL, s.d);
    assert.equal(s.out.texts.length, 0);
    await answerOffer(parcel(text, wamid!), ALL, s.d);
    await answerOffer(parcel(text, wamid!), ALL, s.d);
    s.later(0.3);
    await sendDueOffers(ALL, s.d);
    assert.deepEqual([s.out.mails.length, s.out.sent.length, s.out.texts.length], [mails, sent, 1], text);
    assert.equal(/#judgeme_product_reviews\n/.test(s.out.texts[0]), mails === 0, "only a customer who has the parcel is asked for a review");
  }
});

test("a refused send is not tried again", async () => {
  let tries = 0;
  const s = store({ sendOffer: async () => (tries++, { error: "The 24-hour reply window has closed." }) });
  await s.confirmed();
  s.later(1);
  await sendDueOffers(ALL, s.d);
  await sendDueOffers(ALL, s.d);
  assert.deepEqual([tries, s.rows[0].status], [1, "failed"]);
});

test("offers left over from a time when it was off are dropped", async () => {
  const s = store();
  await s.confirmed();
  s.later(8 * 24);
  await sendDueOffers(ALL, s.d);
  assert.deepEqual(s.out.sent, []);
  assert.ok(s.rows.every((r) => r.status === "skipped"));
});
