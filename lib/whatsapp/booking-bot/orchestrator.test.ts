import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { BotConfig, BotSession, HotelApi } from "./engine";
import type { BotGuestMessage } from "./input";
import { processGuestMessage, repeatStaffAlerts, type AlertDeps, type WaitingAlert, type ContactRow, type RunnerDeps, type StoredSession } from "./orchestrator";

const NOW = new Date("2026-11-17T05:00:00Z");
const CONFIG: BotConfig = { hotelName: "Hotel Elegant Executive Suites", advance: { mode: "percent", value: 30 }, holdMinutes: 120, paymentText: "Easypaisa 0300 0000000", refundNote: "", info: [] };
const ROOMS = [{ roomId: "r1", name: "King Room", total: 17000, perNight: 8500, nights: 2, refundable: true, requiresAdvance: false, available: true }];

const CONTACT: ContactRow = { id: "c1", wa_id: "923001234567", name: "Ali Raza", ref_source: "FB", ref_code: "EFC1", opted_out_at: null, intervened_at: null, resolved_at: null };
const msg = (over: Partial<BotGuestMessage> = {}): BotGuestMessage => ({ accountId: "a1", contactId: "c1", wamid: "w1", type: "text", body: "hi", at: NOW.toISOString(), raw: {}, ...over });

function fakeApi(): HotelApi {
  return {
    lookup: async () => ({ ok: true, bookings: [] }),
    quote: async () => ({ ok: true, nights: 2, rooms: ROOMS }),
    create: async () => ({ ok: true, bookingRef: "HE-NEW123", grandTotal: 17000, roomName: "King Room" }),
    attachReceipt: async () => ({ ok: true }),
    cancel: async () => ({ ok: true }),
  };
}

type World = {
  deps: RunnerDeps;
  sessions: Map<string, StoredSession>;
  texts: string[];
  interactives: Record<string, unknown>[];
  pins: unknown[];
  /** Every attempt to send, in order. */
  tried: string[];
  booked: unknown[];
  handoffs: string[];
  alerts: string[];
  tags: { add: string; remove?: string }[];
  logs: string[];
};
function world(over: { account?: boolean; config?: Partial<BotConfig>; staffChatting?: boolean; staffWroteAt?: string; contact?: Partial<ContactRow>; sendInteractive?: () => { error: string } | { ok: true }; sendText?: () => { error: string } | { ok: true }; optInOpen?: boolean; sendLocation?: () => { error: string; mayHaveSent?: true } | { ok: true } } = {}): World {
  const w: World = { deps: null as unknown as RunnerDeps, sessions: new Map(), texts: [], interactives: [], pins: [], tried: [], booked: [], handoffs: [], alerts: [], tags: [], logs: [] };
  w.deps = {
    account: async () => (over.account === false ? null : { config: { ...CONFIG, ...over.config }, api: fakeApi() }),
    contact: async () => ({ ...CONTACT, ...over.contact }),
    loadSession: async (id) => w.sessions.get(id) ?? null,
    saveSession: async (id, _a, s, wamid) => { w.sessions.set(id, { session: s, lastWamid: wamid, updatedAt: NOW.toISOString() }); },
    optInOpen: async () => over.optInOpen ?? false,
    staffIsChatting: async (_id, since) => (over.staffWroteAt ? over.staffWroteAt >= since : (over.staffChatting ?? true)),
    sendText: async (_id, body) => { w.tried.push("text"); const r = over.sendText?.() ?? { ok: true as const }; if ("ok" in r) w.texts.push(body); return r; },
    sendInteractive: async (_id, i) => { w.tried.push("buttons"); const r = over.sendInteractive?.() ?? { ok: true as const }; if ("ok" in r) w.interactives.push(i); return r; },
    sendLocation: async (_id, pin) => { w.tried.push("pin"); const r = over.sendLocation?.() ?? { ok: true as const }; if ("ok" in r) w.pins.push(pin); return r; },
    recordBooking: async (_id, c) => { w.booked.push(c); },
    handoff: async (id) => { w.handoffs.push(id); },
    alertStaff: async (_id, _c, body) => { w.alerts.push(body); return { ok: true }; },
    tag: async (_id, t) => { w.tags.push(t); },
    now: () => NOW,
    receiptLinkFor: (id) => `https://adsbyshoaib.com/dashboard/whatsapp?chat=${id}`,
    log: (l) => w.logs.push(l),
  };
  return w;
}

describe("the map pin", () => {
  const pin = { latitude: 30.21, longitude: 71.47, name: "Hotel Test", address: "77A, Multan" };
  const config = { staffBooks: true, pin, info: [{ title: "Location & contact", body: "77A, Multan" }] };
  const asked = msg({ type: "text", body: "location?", raw: { type: "text", text: { body: "location?" } } });
  it("goes out before the answer, and as a link when WhatsApp refuses it", async () => {
    const w = world({ config });
    await processGuestMessage(asked, w.deps);
    assert.deepEqual([w.pins, w.tried], [[pin], ["pin", "buttons"]]);
    const refused = world({ config, sendLocation: () => ({ error: "not supported" }) });
    await processGuestMessage(asked, refused.deps);
    assert.match(refused.texts[0], /google\.com\/maps\/search\/\?api=1&query=30\.21,71\.47/);
    assert.deepEqual(refused.tried, ["pin", "text", "buttons"]);
    const unsure = world({ config, sendLocation: () => ({ error: "not confirmed", mayHaveSent: true }) });
    await processGuestMessage(asked, unsure.deps);
    assert.deepEqual(unsure.tried, ["pin", "buttons"]);
  });
});

describe("speed", () => {
  it("the shown rates are made ready with every message, and a failure there changes nothing", async () => {
    const w = world({ config: { staffBooks: true } });
    let warmed = 0;
    w.deps.warmRates = async () => { warmed += 1; throw new Error("hotel is down"); };
    assert.deepEqual(await processGuestMessage(msg(), w.deps), { ran: true, sent: 1 });
    assert.equal(warmed, 1);
  });

  it("each answer says where the time went", async () => {
    const w = world({ config: { staffBooks: true } });
    let t = NOW.getTime() + 4000;
    w.deps.now = () => new Date((t += 100));
    let ms: unknown;
    const send = w.deps.sendInteractive;
    w.deps.sendInteractive = (id, i, s, times) => { ms = times; return send(id, i, s, times); };
    await processGuestMessage(msg(), w.deps);
    assert.equal((ms as { arrived: number }).arrived, 4100);
    assert.ok((ms as { read: number }).read > 0 && (ms as { decided: number }).decided > 0);
  });
});

describe("when the bot answers", () => {
  it("staff messages from before Resolve don't keep the bot quiet, newer ones do", async () => {
    const contact = { resolved_at: "2026-11-17T04:00:00Z", intervened_at: "2026-11-17T04:30:00Z" };
    assert.equal((await processGuestMessage(msg(), world({ contact, staffWroteAt: "2026-11-17T03:00:00.000Z" }).deps)).ran, true);
    assert.equal((await processGuestMessage(msg(), world({ contact, staffWroteAt: "2026-11-17T04:30:00.000Z" }).deps)).reason, "staff_chatting");
  });

  it("an emoji reaction gets no answer", async () => {
    const w = world();
    assert.deepEqual(await processGuestMessage(msg({ type: "reaction", body: null }), w.deps), { ran: false, reason: "reaction" });
    assert.equal(w.sessions.size, 0);
  });

  it("says hello with buttons and saves where the guest is", async () => {
    const w = world();
    const r = await processGuestMessage(msg(), w.deps);
    assert.deepEqual(r, { ran: true, sent: 1 });
    assert.equal(w.interactives.length, 1);
    assert.equal((w.interactives[0] as { type: string }).type, "button");
    assert.equal(w.sessions.get("c1")?.session.step, "menu");
    assert.equal(w.sessions.get("c1")?.lastWamid, "w1");
  });

  it("is off for a number without the bot", async () => {
    const w = world({ account: false });
    assert.deepEqual(await processGuestMessage(msg(), w.deps), { ran: false, reason: "bot_off" });
    assert.equal(w.interactives.length + w.texts.length, 0);
  });

  it("a button tap continues the conversation", async () => {
    const w = world();
    await processGuestMessage(msg(), w.deps);
    const r = await processGuestMessage(msg({ wamid: "w2", type: "interactive", body: "Book a room", raw: { interactive: { button_reply: { id: "book", title: "Book a room" } } } }), w.deps);
    assert.equal(r.ran, true);
    assert.equal(w.sessions.get("c1")?.session.step, "ask_checkin");
    assert.match(w.texts[0], /check-in date/);
  });

  it("a booking is recorded on the chat with the booking ref, and the receipt hands the chat to staff", async () => {
    const w = world();
    w.sessions.set("c1", {
      session: { step: "confirm", data: { checkIn: "2026-12-05", nights: 2, adults: 2, children: 0, roomId: "r1", roomName: "King Room", total: 17000, guestName: "Ali Raza" }, strikes: 0 },
      lastWamid: "w0",
      updatedAt: NOW.toISOString(),
    });
    await processGuestMessage(msg({ wamid: "w5", type: "interactive", raw: { interactive: { button_reply: { id: "confirm", title: "Confirm booking" } } } }), w.deps);
    assert.equal(w.booked.length, 1);
    assert.equal((w.booked[0] as { bookingRef: string }).bookingRef, "HE-NEW123");
    assert.equal(w.handoffs.length, 0); // waiting for the guest's payment is not a job for staff yet
    await processGuestMessage(msg({ wamid: "w6", type: "image", body: null }), w.deps);
    assert.deepEqual(w.handoffs, ["c1"]); // now staff must check the payment
    assert.equal(w.sessions.get("c1")?.session.step, "done");
  });
});

describe("when the bot stays quiet", () => {
  it("opted out", async () => {
    const w = world({ contact: { opted_out_at: "2026-11-01T00:00:00Z" } });
    assert.equal((await processGuestMessage(msg(), w.deps)).reason, "opted_out");
    assert.equal(w.interactives.length + w.texts.length, 0);
  });
  it("staff are answering", async () => {
    const w = world({ contact: { intervened_at: "2026-11-17T04:00:00Z" } });
    assert.equal((await processGuestMessage(msg(), w.deps)).reason, "staff_chatting");
  });
  it("but the phone app's canned greeting is not staff: the bot keeps answering", async () => {
    const w = world({ contact: { intervened_at: "2026-11-17T04:00:00Z" }, staffChatting: false });
    const r = await processGuestMessage(msg(), w.deps);
    assert.equal(r.ran, true);
    assert.equal(w.interactives.length, 1);
  });
  it("STOP and the marketing YES", async () => {
    assert.equal((await processGuestMessage(msg({ body: "STOP" }), world().deps)).reason, "stop_or_start");
    assert.equal((await processGuestMessage(msg({ body: "YES" }), world({ optInOpen: true }).deps)).reason, "opt_in_answer");
  });
  it("a webhook retry of the same message is not answered twice", async () => {
    const w = world();
    await processGuestMessage(msg(), w.deps);
    const again = await processGuestMessage(msg(), w.deps);
    assert.deepEqual(again, { ran: false, reason: "already_handled" });
    assert.equal(w.interactives.length, 1);
  });
  it("a chat parked with staff starts fresh after staff resolved it", async () => {
    const w = world({ contact: { resolved_at: "2026-11-17T06:00:00Z" } });
    w.sessions.set("c1", { session: { step: "handoff", data: {}, strikes: 0 } as BotSession, lastWamid: "old", updatedAt: "2026-11-17T04:00:00Z" });
    const r = await processGuestMessage(msg({ wamid: "w9" }), w.deps);
    assert.equal(r.ran, true);
    assert.equal(w.sessions.get("c1")?.session.step, "menu");
  });
});

describe("when sending is not possible", () => {
  it("a number that can't show buttons gets the same words as text", async () => {
    const w = world({ sendInteractive: () => ({ error: "Interactive messages are not supported" }) });
    const r = await processGuestMessage(msg(), w.deps);
    assert.equal(r.sent, 1);
    assert.equal(w.interactives.length, 0);
    assert.match(w.texts[0], /• Book a room/);
  });

  it("when the 24-hour window is closed it stops and does not retry as text", async () => {
    const w = world({ sendInteractive: () => ({ error: "The 24-hour reply window has closed." }) });
    const r = await processGuestMessage(msg(), w.deps);
    assert.deepEqual(r, { ran: true, sent: 0 });
    assert.equal(w.texts.length, 0);
  });

  it("an unexpected error in the engine is logged and does not break the webhook", async () => {
    const w = world();
    const base = w.deps.account;
    w.deps.account = async (id) => {
      const a = await base(id);
      return a && { ...a, api: { ...a.api, lookup: async () => { throw new Error("boom"); } } };
    };
    const r = await processGuestMessage(msg(), w.deps);
    assert.deepEqual(r, { ran: false, reason: "error" });
    assert.match(w.logs[0], /boom/);
  });
});

describe("staff make the bookings", () => {
  const STAFF = { staffBooks: true, alertEmail: "desk@hotel.test", advance: { mode: "none" as const, value: 0 } };
  const atCheck = (): StoredSession => ({
    session: { step: "confirm", data: { checkIn: "2026-12-05", nights: 2, adults: 2, children: 0, roomId: "r1", roomName: "King Room", total: 17000, guestName: "Ali Raza" }, strikes: 0 },
    lastWamid: "w0",
    updatedAt: NOW.toISOString(),
  });

  it("in a test only the test numbers are answered", async () => {
    const real = world({ config: { ...STAFF, testNumbers: ["923009999999"] } });
    assert.deepEqual(await processGuestMessage(msg({ body: "talk to staff" }), real.deps), { ran: false, reason: "not_a_test_number" });
    assert.equal(real.texts.length + real.interactives.length + real.alerts.length + real.handoffs.length + real.tags.length + real.sessions.size, 0);
    const tester = world({ config: { ...STAFF, testNumbers: ["923001234567"] } });
    assert.equal((await processGuestMessage(msg(), tester.deps)).ran, true);
  });

  it("a complete request marks the chat, alerts staff once and is remembered for the repeat; nothing is booked", async () => {
    const w = world({ config: STAFF });
    w.sessions.set("c1", atCheck());
    await processGuestMessage(msg({ body: "yes" }), w.deps);
    assert.deepEqual([w.handoffs, w.booked.length, w.alerts.length], [["c1"], 0, 1]);
    assert.deepEqual(w.tags, [{ add: "qualified", remove: "not a guest" }]);
    assert.deepEqual(w.sessions.get("c1")?.session.data.alert, { at: NOW.toISOString(), text: w.alerts[0], tries: 1 });
    // The guest writes again: the bot is quiet and staff are not alerted a second time.
    await processGuestMessage(msg({ wamid: "w2", body: "ok thanks" }), w.deps);
    assert.equal(w.alerts.length, 1);
    assert.ok(w.sessions.get("c1")?.session.data.alert);
  });

  it("a failing alert is logged and the guest still gets the answer", async () => {
    const w = world({ config: STAFF });
    w.deps.alertStaff = async () => { throw new Error("mail down"); };
    w.sessions.set("c1", atCheck());
    const r = await processGuestMessage(msg({ body: "yes" }), w.deps);
    assert.deepEqual(r, { ran: true, sent: 1 });
    assert.match(w.logs[0], /mail down/);
  });

  it("a guest who comes back a day after an old handoff is answered again", async () => {
    const w = world({ config: STAFF });
    w.sessions.set("c1", { session: { step: "handoff", data: {}, strikes: 0 }, lastWamid: "old", updatedAt: "2026-11-16T04:00:00Z" });
    await processGuestMessage(msg(), w.deps);
    assert.equal(w.interactives.length, 1);
    assert.equal(w.sessions.get("c1")?.session.step, "menu");
  });

  it("a number with no alert email sends no alert", async () => {
    const w = world();
    await processGuestMessage(msg({ body: "talk to staff" }), w.deps);
    assert.deepEqual([w.handoffs.length, w.alerts.length], [1, 0]);
  });
});

describe("repeatStaffAlerts", () => {
  const AT = "2026-11-17T04:45:00.000Z"; // 15 minutes before NOW
  const row = (tries: number, id = "c1"): WaitingAlert => ({ contactId: id, accountId: "a1", data: { guestName: "Ali", alert: { at: AT, text: "New booking request: Ali", tries } }, updatedAt: AT });
  function alertWorld(rows: WaitingAlert[], over: Partial<AlertDeps> = {}) {
    const sent: string[] = [];
    const deps: AlertDeps = {
      waiting: async () => rows,
      answered: async () => false,
      claim: async (r, tries, next) => {
        if (r.data.alert?.tries !== tries) return false;
        r.data = next;
        return true;
      },
      send: async (_r, body) => { sent.push(body); return { ok: true }; },
      now: () => NOW,
      ...over,
    };
    return { sent, deps };
  }

  it("sends the alert again and counts it, keeping the guest's answers", async () => {
    const r = row(1);
    const w = alertWorld([r]);
    assert.deepEqual(await repeatStaffAlerts(w.deps), { repeated: 1 });
    assert.deepEqual(w.sent, ["Still waiting (alert 2): New booking request: Ali"]);
    assert.deepEqual([r.data.guestName, r.data.alert?.tries, r.data.alert?.at], ["Ali", 2, NOW.toISOString()]);
  });

  it("stops once a person answered, or after 3 alerts", async () => {
    const answered = row(1);
    const used = row(3);
    const w = alertWorld([answered], { answered: async () => true });
    await repeatStaffAlerts(w.deps);
    const w2 = alertWorld([used]);
    await repeatStaffAlerts(w2.deps);
    assert.deepEqual([w.sent.length, w2.sent.length, answered.data.alert, used.data.alert], [0, 0, undefined, undefined]);
  });

  it("a failed email is not counted as an alert", async () => {
    const r = row(1);
    const w = alertWorld([r], { send: async () => ({ error: "mail down" }) });
    assert.deepEqual(await repeatStaffAlerts(w.deps), { repeated: 0 });
    assert.deepEqual([r.data.alert?.tries, r.data.alert?.at], [1, NOW.toISOString()]);
  });

  it("an alert taken by another run is not sent twice, and one failure doesn't stop the rest", async () => {
    const taken = alertWorld([row(1)], { claim: async () => false });
    await repeatStaffAlerts(taken.deps);
    assert.equal(taken.sent.length, 0);
    const w = alertWorld([row(1, "bad"), row(1, "good")], { answered: async (id) => { if (id === "bad") throw new Error("db"); return false; } });
    assert.deepEqual(await repeatStaffAlerts(w.deps), { repeated: 1 });
  });

  it("stops when its time is used up", async () => {
    let t = NOW.getTime();
    const w = alertWorld([row(1), row(1, "c2"), row(1, "c3")], { now: () => new Date((t += 6000)) });
    assert.deepEqual(await repeatStaffAlerts(w.deps), { repeated: 2 });
  });
});
