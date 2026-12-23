import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { handle, type ActiveBooking, type BotConfig, type BotDeps, type BotInput, type BotMessage, type BotOutput, type BotSession, type HotelApi } from "./engine";
import { nightsBetween } from "./parse";
import { FORM_NAME } from "./form";
import { plainText, toInteractive } from "./messages";

const NOW = new Date("2026-12-22T11:00:00Z"); // 22 Dec 2026, 16:00 in Pakistan
const room = (roomId: string, name: string, preTax: number, over: object = {}) => ({ roomId, name, preTax, total: Math.round(preTax * 1.26), perNight: Math.round((preTax * 1.26) / 2), nights: 2, refundable: true, requiresAdvance: false, available: true, ...over });
// Prices for 2 nights; the hotel in these tests charges by the night (see quote).
const ROOMS = [room("king", "King Room", 13000), room("triple", "Standard Triple Room", 15200), room("family", "Family Suite", 24000), room("pres", "Presidential Suite", 22000, { available: false, reason: "Sleeps up to 1 guests." })];
const INFO = [
  { title: "Room sizes", body: "King Room: 2 adults." }, { title: "Location & contact", body: "Gulgasht Colony" }, { title: "Payment & tax", body: "26%" },
  { title: "Check-in & check-out", body: "Check-in 24 hours. Check-out at 12:00 noon." }, { title: "Breakfast & facilities", body: "Breakfast, WiFi and parking are free." }, { title: "Hotel rules", body: "Pets are not allowed." },
];
const PHOTOS = ["King Room", "Standard Triple Room", "Family Suite"].flatMap((r) => [1, 2].map((n) => ({ room: r, url: `https://hotel.test/${r.replace(/ /g, "-")}-${n}.jpg` })));

type Calls = { name: string; arg: unknown }[];
function world(config: Partial<BotConfig> = {}, over: Partial<HotelApi> = {}) {
  const calls: Calls = [];
  const never = async (): Promise<never> => { throw new Error("staff make the bookings: the bot must not call this"); };
  const api: HotelApi = {
    lookup: async () => ({ ok: true, bookings: [] }),
    quote: async (arg) => { calls.push({ name: "quote", arg }); const nights = nightsBetween(arg.checkIn, arg.checkOut); return { ok: true, nights, rooms: ROOMS.map((r) => ({ ...r, nights, preTax: (r.preTax / 2) * nights, total: (r.total / 2) * nights })) }; },
    create: never, attachReceipt: never, cancel: never,
    ...over,
  };
  const deps: BotDeps = { api, now: () => NOW, config: { hotelName: "Hotel Test", staffBooks: true, alertEmail: "desk@hotel.test", advance: { mode: "none", value: 0 }, holdMinutes: 120, paymentText: "", refundNote: "", info: INFO, photos: PHOTOS, hotelPhoto: "https://hotel.test/front.jpg", ...config } };
  return { deps, calls };
}
const FORM = { form: { id: "77", draft: true } };
const phone = "923001234567";
const text = (t: string): BotInput => ({ kind: "text", text: t, phone, profileName: "Late payer Ali" });
const tap = (id: string): BotInput => ({ kind: "button", id, phone });
const form = (over: object = {}): BotInput => ({ kind: "form", phone, form: JSON.stringify({ form: FORM_NAME, stay: { "start-date": "2026-12-25", "end-date": "2026-12-27" }, adults: "2", children: "1", name: "Ali Raza", email: "ali@example.com", ...over }) });

async function run(inputs: BotInput[], deps: BotDeps, s: BotSession | null = null): Promise<BotOutput> {
  let out = await handle(s, inputs[0], deps);
  check(out, inputs[0]);
  for (const i of inputs.slice(1)) {
    out = await handle(out.session, i, deps);
    check(out, i);
  }
  return out;
}
/** What must hold for every single answer: never two messages, nothing over WhatsApp's limits, and always a way on. */
function check(out: BotOutput, i: BotInput) {
  const about = JSON.stringify(i);
  assert.ok(out.messages.length <= 1, `one message per answer: ${about}`);
  const [m] = out.messages;
  if (!m) return;
  assert.ok(m.body.length <= 1024, about);
  if ("footer" in m && m.footer) assert.ok(m.footer.length <= 60, m.footer);
  if (m.type === "buttons") {
    assert.ok(m.buttons.length <= 3);
    for (const b of m.buttons) assert.ok(b.title.length <= 20 && !b.title.endsWith("…"), b.title);
  }
  assert.notEqual(m.type, "list", `a list opens as a popup: ${about}`);
  if (m.type === "cards") assert.ok(m.cards.length >= 2 && new Set(m.cards.map((c) => c.buttons.length)).size === 1);
}
const only = (out: BotOutput): BotMessage => out.messages[0];
const body = (out: BotOutput) => only(out)?.body ?? "";
const ids = (out: BotOutput): string[] => {
  const m = only(out);
  return !m ? [] : m.type === "buttons" ? m.buttons.map((b) => b.id) : m.type === "list" ? [...m.rows, ...(m.more ?? [])].map((r) => r.id) : m.type === "cards" ? m.cards.flatMap((c) => c.buttons.map((b) => b.id)) : [];
};

describe("the booking form", () => {
  it("form, room, send: three steps to a complete request for staff, nothing booked", async () => {
    const w = world(FORM);
    let out = await run([text("Hi"), tap("book")], w.deps);
    const m = only(out);
    assert.equal(m.type, "form");
    if (m.type === "form") assert.deepEqual([m.form, m.data.min_date, m.data.name], [FORM.form, "2026-12-22", ""]); // never the hotel's own phone book name
    out = await run([form()], w.deps, out.session);
    assert.equal(out.session.step, "pick_room");
    assert.deepEqual(w.calls.at(-1)?.arg, { checkIn: "2026-12-25", checkOut: "2026-12-27", adults: 2, children: 1 });
    assert.deepEqual(ids(out), ["r_0", "r_1", "r_2"]);
    out = await run([tap("r_0")], w.deps, out.session);
    assert.equal(out.session.step, "confirm");
    assert.match(body(out), /Fri,? 25 Dec 2026 to Sun,? 27 Dec 2026 \(2 nights\)/);
    assert.deepEqual(ids(out), ["send", "change", "menu"]);
    assert.equal(out.staffAlert, undefined);
    out = await run([tap("send")], w.deps, out.session);
    assert.deepEqual([out.session.step, out.handoff, out.created], ["handoff", true, undefined]);
    assert.match(body(out), /not booked yet/);
    for (const part of [/^New booking request: Ali Raza/, /25 Dec 2026/, /2 adults, 1 child/, /Room: King Room/, /Total: Rs 16,380/, /Email: ali@example\.com/, /WhatsApp: \+923001234567/]) assert.match(out.staffAlert!, part);
    assert.deepEqual(out.tags, { add: "qualified", remove: "not a guest" });
  });

  it("dates that can't be booked ask for the date instead of failing", async () => {
    const out = await run([tap("book"), form({ stay: { "start-date": "2026-12-25", "end-date": "2026-12-25" } })], world(FORM).deps);
    assert.equal(out.session.step, "ask_checkin");
  });

  it("the same details can be written in one message, with or without the form", async () => {
    for (const config of [FORM, {}]) {
      const out = await run([tap("book"), text("25 Dec, 2 nights, 2 adults, Ali Khan")], world(config).deps);
      assert.equal(out.session.step, "pick_room");
      assert.equal(out.session.data.guestName, "Ali Khan");
    }
  });

  it("only what is missing is asked", async () => {
    const { deps } = world();
    let out = await run([text("need a room 25 dec")], deps);
    assert.equal(out.session.step, "ask_nights");
    out = await run([text("4"), text("2 adults"), text("king room")], deps, out.session);
    assert.equal(out.session.step, "ask_name");
    out = await run([text("Sara Khan")], deps, out.session);
    assert.equal(out.session.step, "confirm");
    assert.deepEqual([out.session.data.nights, out.session.data.guestName], [4, "Sara Khan"]);
  });
});

describe("looking around in the middle of a booking", () => {
  it("info and photos keep the booking, and Continue booking goes back to the same place", async () => {
    const { deps } = world(FORM);
    let out = await run([tap("book"), form(), text("where is the hotel?")], deps);
    assert.match(body(out), /Gulgasht/);
    assert.deepEqual(ids(out), ["resume", "rates", "menu"]);
    out = await run([tap("rates"), tap("i_4"), text("need room images")], deps, out.session);
    assert.equal(only(out).type, "cards");
    assert.match(body(out), /Write “continue”/);
    assert.equal((await run([text("continue")], deps, out.session)).session.step, "pick_room");
    out = await run([tap("menu")], deps, out.session);
    assert.ok(ids(out).includes("resume") && /“staff”/.test(plainText(only(out))));
    out = await run([tap("resume")], deps, out.session);
    assert.equal(out.session.step, "pick_room");
    assert.equal(out.session.data.guestName, "Ali Raza");
  });

  it("hotel info shows every topic in the chat: a button or its number", async () => {
    const { deps } = world();
    const list = await run([text("Hi"), tap("rates")], deps);
    assert.match(body(list), /1\. Rooms & rates\n2\. Room sizes\n3\. Location & contact/);
    assert.deepEqual(ids(list), ["i_1", "i_2", "info_rooms"]);
    let out = await run([text("7")], deps, list.session);
    assert.match(body(out), /Pets are not allowed/);
    out = await run([text("1.")], deps, out.session); // another number from the same list
    assert.match(body(out), /\*Our rooms\*/);
    assert.equal((await run([text("25 dec 2 adults"), tap("rates"), tap("resume"), text("3")], deps)).session.data.nights, 3); // back at the booking a number is an answer again
  });

  it("rooms are photo cards with the price, or numbered lines without photos", async () => {
    const ask = text("25 Dec, 2 nights, 2 adults, Ali Khan");
    const cards = only(await run([ask], world().deps));
    assert.ok(cards.type === "cards" && /^\*King Room\*\nRs 13,000 \+ Rs 3,380 tax = Rs 16,380$/.test(cards.cards[0].body ?? ""));
    const bare = world({ photos: [] }).deps;
    const out = await run([ask], bare);
    assert.match(body(out), /2\. \*Standard Triple Room\*/);
    assert.deepEqual(ids(out), ["r_0", "r_1", "r_2"]);
    assert.equal((await run([text("2")], bare, out.session)).session.data.roomName, "Standard Triple Room");
  });

  it("“change” and “new booking” can be written instead of tapped", async () => {
    for (const taps of [[], [tap("r_0")]]) {
      const at = [text("25 Dec, 2 nights, 2 adults"), ...taps];
      const changed = await run([...at, text("change")], world().deps);
      assert.deepEqual([changed.session.step, changed.session.data.checkIn], ["ask_details", "2026-12-25"]);
      const again = await run([...at, text("new booking")], world().deps);
      assert.deepEqual([again.session.step, again.session.data.checkIn, again.session.data.guestName], ["ask_details", undefined, undefined]);
    }
  });

  it("a question does not end a half-asked step", async () => {
    const out = await run([text("room for 25 dec"), text("is parking free?"), text("3")], world().deps);
    assert.deepEqual([out.session.step, out.session.data.nights], ["ask_guests", 3]);
  });

  it("buttons of older messages still work at any step", async () => {
    const { deps } = world(FORM);
    let out = await run([tap("book"), form(), tap("r_0"), tap("n_3")], deps); // changes the nights from an old message
    assert.deepEqual([out.session.step, out.session.data.nights, out.session.data.roomName], ["confirm", 3, "King Room"]);
    assert.equal(out.session.data.total, 24570); // priced again for 3 nights
    out = await run([tap("no_such_button")], deps, out.session);
    assert.ok(out.messages.length);
  });

  it("Change details keeps the rest and prices the stay again", async () => {
    const w = world(FORM);
    let out = await run([tap("book"), form(), tap("r_0"), tap("change")], w.deps);
    const m = only(out);
    assert.ok(m.type === "form" && m.data.name === "Ali Raza");
    const before = w.calls.length;
    out = await run([text("make it 3 adults")], w.deps, out.session);
    assert.equal(w.calls.length, before + 1);
    assert.deepEqual([out.session.step, out.session.data.adults, out.session.data.children, out.session.data.roomName], ["confirm", 3, 1, "King Room"]);
  });

  it("'ok' sends the request, but 'ok but 3 adults' changes it", async () => {
    const { deps } = world(FORM);
    const at = (await run([tap("book"), form(), tap("r_0")], deps)).session;
    assert.equal((await run([text("ok")], deps, at)).handoff, true);
    const out = await run([text("ok but 3 adults")], deps, at);
    assert.deepEqual([out.handoff, out.session.data.adults], [undefined, 3]);
  });
});

describe("dates", () => {
  it("a date that has just passed is asked about, with the year", async () => {
    const { deps } = world();
    let out = await run([tap("book"), text("6/12, 2 nights, 2 adults")], deps);
    assert.match(body(out), /6 Dec 2026 has already passed/);
    assert.match(body(out), /6 Dec 2027/);
    assert.equal(out.session.data.checkIn, undefined);
    const next = await run([tap("d_2027-12-06")], deps, out.session);
    assert.deepEqual([next.session.step, next.session.data.checkIn, next.session.data.nights], ["pick_room", "2027-12-06", 2]);
    out = await run([tap("dates"), text("26 dec")], deps, out.session);
    assert.equal(out.session.data.checkIn, "2026-12-26");
  });

  it("'Today' on yesterday's message is not a past booking", async () => {
    assert.equal((await run([text("room for 25 dec"), tap("d_2026-12-21")], world().deps)).session.step, "ask_checkin");
  });
});

describe("photos", () => {
  it("'need room images' as the first message shows the rooms, not the date question", async () => {
    const out = await run([text("need room images")], world().deps);
    const m = only(out);
    assert.equal(m.type, "cards");
    if (m.type === "cards") {
      assert.deepEqual(m.cards.map((c) => c.image), PHOTOS.filter((_, i) => i % 2 === 0).map((p) => p.url));
      assert.match(m.cards[0].body ?? "", /\*King Room\*\nRs 6,500 per night \+ 26% tax/);
    }
    assert.ok(ids(out).includes("w_King Room") && ids(out).includes("p_King Room"));
  });

  it("'Book this room' goes on with that room once the details are in", async () => {
    let out = await run([tap("rooms"), tap("w_King Room")], world(FORM).deps);
    assert.match(body(out), /King Room/);
    out = await run([form()], world(FORM).deps, out.session);
    assert.deepEqual([out.session.step, out.session.data.roomName], ["confirm", "King Room"]);
  });

  it("a wanted room that is too small is said so, with the ones that fit", async () => {
    const out = await run([text("presidential suite photos"), text("need the Presidential Suite 25 dec 2 nights 2 adults")], world({ photos: [...PHOTOS, { room: "Presidential Suite", url: "https://hotel.test/p.jpg" }] }).deps);
    assert.equal(out.session.step, "pick_room");
    assert.match(body(out), /Presidential Suite does not fit/);
  });

  it("a wanted room without a confirmed price goes to staff, and the guest can go on with another", async () => {
    const { deps } = world({ photos: [...PHOTOS, { room: "Garden Cottage", url: "https://hotel.test/g.jpg" }] });
    const out = await run([text("garden cottage photos"), text("need the Garden Cottage 25 dec 2 nights 2 adults")], deps);
    assert.equal(out.session.step, "handoff");
    assert.match(out.staffAlert!, /Garden Cottage[\s\S]*no confirmed price/);
    assert.equal((await run([text("garden cottage photos"), text("need the Garden Cottage 25 dec 2 nights 2 adults"), tap("resume")], deps)).session.step, "pick_room");
  });

  it("one room's photos, a room with a single photo, and a hotel without photos", async () => {
    assert.equal(only(await run([text("triple room pics")], world().deps)).type, "cards");
    const one = only(await run([text("king room photo")], world({ photos: [PHOTOS[0], PHOTOS[2]] }).deps));
    assert.ok(one.type === "buttons" && one.image === PHOTOS[0].url);
    assert.match(body(await run([tap("rooms")], world({ photos: [] }).deps)), /King Room: Rs 6,500 per night/);
  });

  it("still shows the photos when the prices can't be loaded", async () => {
    const out = await run([tap("rooms")], world({}, { quote: async () => ({ ok: false, error: "down" }) }).deps);
    assert.equal(only(out).type, "cards");
    assert.equal(out.handoff, undefined);
  });
});

describe("after the request has gone to staff", () => {
  const sent = async (deps: BotDeps) => {
    const { session } = await run([tap("book"), form(), tap("r_0"), tap("send")], deps);
    return { ...session, data: { ...session.data, alert: { at: NOW.toISOString(), text: "x", tries: 1 } } };
  };

  it("questions, photos and old buttons are still answered, without a second alert", async () => {
    const { deps } = world(FORM);
    const s = await sent(deps);
    for (const i of [text("need room images"), text("where is the hotel?"), text("Rates?"), tap("rates"), tap("i_1"), tap("menu"), text("hi")]) {
      const out = await run([i], deps, s);
      assert.equal(out.messages.length, 1, JSON.stringify(i));
      assert.deepEqual([out.session.step, out.staffAlert, out.handoff], ["handoff", undefined, undefined]);
    }
    assert.match(body(await run([text("Rates?")], deps, s)), /King Room: Rs\.? ?6,500 per night/);
  });

  it("what the guest writes to staff is left to staff", async () => {
    const { deps } = world(FORM);
    const s = await sent(deps);
    for (const said of ["ok thanks", "please make it 3 nights", "I will pay tomorrow", "check in will be late", "the price is too high", "the price is too high?", "last price?"]) assert.deepEqual((await run([text(said)], deps, s)).messages, [], said);
  });

  it("a second tap on Send does not send it twice, and a new booking is possible", async () => {
    const { deps } = world(FORM);
    const s = await sent(deps);
    for (const id of ["send", "book", "r_1", "resume", "change"]) {
      const out = await run([tap(id)], deps, s);
      assert.match(body(out), /already has your request/, id);
      assert.equal(out.staffAlert, undefined);
    }
    const out = await run([tap("new")], deps, s);
    assert.equal(out.session.step, "ask_details");
    assert.deepEqual([out.session.data.checkIn, out.session.data.guestName], [undefined, "Ali Raza"]);
    assert.ok(out.session.data.alert, "staff are still reminded of the first request");
  });
});

describe("when the bot hands over or stays out", () => {
  it("asking for staff half way tells them what is known so far", async () => {
    const out = await run([tap("book"), text("25 Dec"), text("talk to staff")], world().deps);
    assert.match(out.staffAlert!, /asked to talk to staff[\s\S]*Check-in: .*25 Dec 2026/);
  });

  it("an email with a staff word in it is an email", async () => {
    const out = await run([tap("book"), text("25 Dec, 2 nights, 2 adults, Ali Khan, manager@acme.com")], world().deps);
    assert.equal(out.session.data.guestEmail, "manager@acme.com");
  });

  it("rooms or rates that can't be loaded go to staff", async () => {
    const { deps } = world(FORM, { quote: async () => ({ ok: false, error: "down" }) });
    assert.match((await run([tap("book"), form()], deps)).staffAlert!, /could not load the rooms/);
    assert.equal((await run([text("Rates?")], deps)).handoff, true);
  });

  it("a group too big for every room goes to staff, but sold-out dates offer other dates", async () => {
    const none = (reason: string) => world(FORM, { quote: async () => ({ ok: true, nights: 2, rooms: ROOMS.map((r) => ({ ...r, available: false, reason })) }) }).deps;
    const big = await run([tap("book"), form({ adults: "4" })], none("Sleeps up to 2 guests."));
    assert.match(big.staffAlert!, /more than one room[\s\S]*4 adults/);
    const full = await run([tap("book"), form()], none("Fully booked on these dates."));
    assert.equal(full.handoff, undefined);
    assert.ok(ids(full).includes("dates"));
  });

  const own = (status: string): ActiveBooking => ({ bookingRef: "HE-AAA111", status, checkIn: "2026-12-25", checkOut: "2026-12-27", nights: 2, grandTotal: 17000, roomName: "King Room", source: "website", hasReceipt: false, matchedBy: "phone" });
  it("a guest staying now goes straight to staff; one with a booking is shown it and may add a room", async () => {
    assert.match((await run([text("Hi")], world({}, { lookup: async () => ({ ok: true, bookings: [own("checked_in")] }) }).deps)).staffAlert!, /staying now.*HE-AAA111/);
    const { deps } = world(FORM, { lookup: async () => ({ ok: true, bookings: [own("pending")] }) });
    const shown = await run([text("Hi")], deps);
    assert.match(body(shown), /HE-AAA111/);
    for (const id of ["extra", "book"]) assert.match((await run([tap(id), form(), tap("r_0"), tap("send")], deps, shown.session)).staffAlert!, /already has a booking/);
  });

  it("an old button or form after the chat was forgotten still finds the guest's booking", async () => {
    const { deps } = world(FORM, { lookup: async () => ({ ok: true, bookings: [own("confirmed")] }) });
    for (const id of ["book", "new", "w_King Room"]) assert.match(body(await run([tap(id)], deps)), /HE-AAA111/, id);
    assert.match(body(await run([tap("i_1")], deps)), /Gulgasht/);
    assert.match((await run([form(), tap("r_0"), tap("send")], deps)).staffAlert!, /already has a booking/);
    const inHouse = world(FORM, { lookup: async () => ({ ok: true, bookings: [own("checked_in")] }) });
    assert.match((await run([form()], inHouse.deps)).staffAlert!, /staying now/);
  });

  it("a booking that waits for its receipt from the other mode goes to a person", async () => {
    const out = await run([{ kind: "media", phone }], world().deps, { step: "await_receipt", data: { bookingRef: "HE-X1" }, strikes: 0 });
    assert.match(out.staffAlert!, /HE-X1/);
  });

  it("a job seeker or vendor gets one polite answer, no staff, and can still book", async () => {
    const { deps } = world();
    for (const said of ["Any job vacancy?", "Naukri chahiye", "We do SEO and digital marketing", "I am a towel supplier", "SEO services, can I talk to the manager"]) {
      const out = await run([text(said)], deps);
      assert.deepEqual([out.tags?.add, out.handoff, out.staffAlert], ["not a guest", undefined, undefined], said);
      const more = await run([text("please reply")], deps, out.session);
      assert.deepEqual(more.messages, []);
      assert.equal((await run([tap("book")], deps, more.session)).session.step, "ask_details");
      assert.equal((await run([text("what is the rent")], deps, more.session)).messages.length, 1);
    }
    for (const said of ["I have a job interview in Multan, need a room", "coming for a job, what are your rates", "job interview, 2 nights stay"]) assert.equal((await run([text(said)], deps)).tags, undefined, said);
  });

  it("typed questions get their answer, first message or later", async () => {
    const { deps } = world();
    const cases: [string, RegExp][] = [["location?", /Gulgasht/], ["Hotel kahan hai", /Gulgasht/], ["is wi-fi free", /WiFi/], ["how much tax", /26%/], ["can I bring a pet", /Pets/], ["what time is check out", /noon/], ["Rates?", /King Room: Rs 6,500/], ["room sizes", /2 adults/]];
    for (const [said, answer] of cases) {
      assert.match(body(await run([text(said)], deps)), answer, said);
      assert.match(body(await run([text("Hi"), text(said)], deps)), answer, said);
    }
    assert.equal((await run([text("book a room with breakfast")], deps)).session.step, "ask_details");
  });

  it("a guest the bot can't understand three times goes to staff, in a booking or before one", async () => {
    const voice: BotInput = { kind: "other", phone };
    for (const first of [text("Hi"), tap("book"), text("room for 25 dec")]) {
      const { deps } = world();
      assert.equal((await run([first, voice, voice], deps)).handoff, undefined);
      assert.equal((await run([first, voice, voice, voice], deps)).handoff, true);
    }
  });
});

describe("how guests really write (each found by playing the guest on 22 Dec 2026)", () => {
  const after = (list: BotInput[]) => run(list, world(FORM).deps);
  const start = text("25 dec 2 nights 2 adults Ali Khan");

  it("a sentence is not taken for the guest's name", async () => {
    const asked = [text("25 dec 2 nights 2 adults"), tap("r_0")];
    for (const said of ["ok", "yes", "actually triple room", "kya nashta free hai", "3 rooms"]) assert.equal((await after([...asked, text(said)])).session.data.guestName, undefined, said);
    for (const [said, name] of [["mera naam Ahmed Raza hai", "Ahmed Raza"], ["Salah ud Din", "Salah ud Din"], ["my name is Sara Khan", "Sara Khan"]]) assert.equal((await after([...asked, text(said)])).session.data.guestName, name);
    assert.equal((await after([start, tap("r_0"), text("name change to Hamza Ali")])).session.data.guestName, "Hamza Ali");
  });

  it("Roman Urdu from hello to the request", async () => {
    const out = await after([text("AOA"), text("mujhe room chahiye"), text("kal 2 raat 2 log"), text("king wala"), text("mera naam Ahmed Raza hai"), text("theek hai bhej do")]);
    assert.match(out.staffAlert!, /^New booking request: Ahmed Raza[\s\S]*Wed,? 23 Dec 2026[\s\S]*King Room/);
  });

  it("changes in the guest's own words, and the number of a room in the list", async () => {
    let out = await after([start, text("2")]);
    assert.equal(out.session.data.roomName, "Standard Triple Room");
    out = await after([start, tap("r_0"), text("3 nights kar dein"), text("actually triple room")]);
    assert.deepEqual([out.session.step, out.session.data.nights, out.session.data.roomName], ["confirm", 3, "Standard Triple Room"]);
  });

  it("two rooms, a haggler, a complaint and rules without an approved answer go to staff with the reason", async () => {
    for (const [said, why] of [["need 2 rooms for 25 dec, 5 people", /more than one room[\s\S]*25 Dec 2026[\s\S]*5 adults/], ["12 people for tomorrow", /large group/], ["2 adults 7 kids", /large group/], ["bohat zyada hai, kuch kam karo", /better price/], ["AC is not working", /problem/], ["couple allowed hai?", /couples/], ["short stay 3 hours", /few hours/], ["do you have a hall for a wedding", /event/], ["jazzcash?", /no approved answer/]] as [string, RegExp][])
      assert.match((await after([text("hi"), text(said)])).staffAlert ?? "", why, said);
    for (const said of ["coming for a wedding, need a room", "do rooms have AC?", "25 dec 2 nights 2 adults, last price?", "I have a meeting in Multan, need a room", "Need room for 2 staff members 25 dec", "next month 2 nights"]) assert.equal((await after([text("hi"), text(said)])).handoff, undefined, said);
  });

  it("cancelling: a real booking goes to staff, an unsent one is explained", async () => {
    for (const said of ["I want to cancel my booking", "meri booking cancel karni hai"]) assert.match((await after([text(said)])).staffAlert!, /change or cancel a booking/);
    const own: ActiveBooking = { bookingRef: "HE-AAA111", status: "confirmed", checkIn: "2026-12-25", checkOut: "2026-12-27", nights: 2, grandTotal: 1, roomName: "King Room", source: "website", hasReceipt: false, matchedBy: "phone" };
    const { deps } = world(FORM, { lookup: async () => ({ ok: true, bookings: [own] }) });
    assert.match((await run([text("cancel my booking")], deps)).staffAlert!, /HE-AAA111/);
    assert.match((await run([text("hi"), text("I want to change my dates")], deps)).staffAlert!, /HE-AAA111/);
    const out = await after([start, tap("r_0"), text("cancel kar dein")]);
    assert.match(body(out), /nothing to cancel/);
    assert.match((await run([text("hi"), text("cancel")], deps)).staffAlert!, /HE-AAA111[\s\S]*They wrote: "cancel"/);
    assert.match((await run([text("cancel")], deps)).staffAlert!, /HE-AAA111/);
    assert.match((await run([text("cancel my booking\nBooking confirmed: HE-BBB222")], deps)).staffAlert!, /They wrote: "cancel my booking Booking confirmed: HE-BBB222"/);
    for (const said of ["cancel policy?", "cancel charges"]) assert.doesNotMatch((await run([text("hi"), text(said)], deps)).staffAlert ?? "", /wants to change or cancel/, said);
    // Also with a new request begun, which can still be changed in the guest's own words.
    assert.match((await run([text("hi"), tap("extra"), start, text("cancel my booking")], deps)).staffAlert!, /HE-AAA111/);
    const changed = await run([text("hi"), tap("extra"), start, tap("r_0"), text("change my booking to 3 nights")], deps);
    assert.deepEqual([changed.handoff, changed.session.data.nights], [undefined, 3]);
    const policy = await after([text("hi"), text("what is your cancellation policy?")]);
    assert.doesNotMatch(policy.staffAlert ?? "", /wants to change or cancel/);
  });

  it("a request with a question for staff in it: staff read both", async () => {
    const out = await after([text("25 dec 2 nights 2 adults Ali Khan, last price?"), tap("r_0"), text("Ali Khan"), tap("send")]);
    assert.match(out.staffAlert!, /^New booking request: Ali Khan\nPlease check that the room is free[^\n]*\nThe guest wants a better price\. They wrote: "25 dec[\s\S]*King Room/);
  });

  it("many rooms or people in words and in Roman Urdu, but not the day of a date", async () => {
    for (const said of ["do rooms chahiye", "mujhe do rooms", "six rooms", "2 double rooms", "saat kamre", "100 people", "das log"]) assert.match((await after([text("hi"), text(said)])).staffAlert ?? "", /large group/, said);
    for (const said of ["do rooms have AC?", "do rooms include breakfast", "dec 25 room chahiye", "dec 25 guests 2"]) assert.equal((await after([text("hi"), text(said)])).handoff, undefined, said);
  });

  it("'baat karo' calls staff, 'sasta kar do' too, a cheap room is a question about the rates", async () => {
    for (const said of ["baat karo", "kisi se baat karein", "sasta kar do"]) assert.equal((await after([text("hi"), text(said)])).handoff, true, said);
    for (const said of ["sasta room?", "cheapest room"]) assert.match(body(await after([text("hi"), text(said)])), /Our rooms/, said);
  });

  it("the name is found next to counts in words, weekdays and a full date", async () => {
    for (const said of ["Friday two nights two adults Ali Khan", "Dec 25 2026 2 nights 2 adults Ali Khan", "25 dec do raat teen log Ali Khan"]) assert.equal((await after([text(said)])).session.data.guestName, "Ali Khan", said);
    assert.equal((await after([text("jumma, 2 raat, 2 log")])).session.data.guestName, undefined);
  });

  it("'tax kitna hai' gets the tax, 'king room kitne ka hai' the rates", async () => {
    assert.match(body(await after([text("tax kitna hai")])), /Payment & tax/);
    assert.match(body(await after([text("king room kitne ka hai")])), /Our rooms/);
  });

  it("handed over for a question, the guest can still book", async () => {
    const out = await after([text("hi"), text("last price?"), start]);
    assert.equal(out.session.step, "pick_room");
  });

  it("thanks is not a misunderstanding, a voice message is explained", async () => {
    const out = await after([text("hi"), text("shukriya"), text("thanks"), text("ok thanks")]);
    assert.deepEqual([out.handoff, out.session.strikes], [undefined, 0]);
    assert.match(body(await after([text("hi"), { kind: "other", phone }])), /voice messages/);
  });
});

describe("the map pin", () => {
  const pin = { latitude: 30.21, longitude: 71.47, name: "Hotel Test", address: "77A, Multan" };
  it("comes with the location answer only, also after the hand-over, with the buttons last", async () => {
    const { deps } = world({ pin });
    for (const list of [[text("location?")], [tap("i_1")], [text("hotel kahan hai?")], [text("hi"), tap("staff"), text("where is the hotel?")]]) {
      let out = await handle(null, list[0], deps);
      for (const i of list.slice(1)) out = await handle(out.session, i, deps);
      assert.deepEqual(out.messages.map((m) => m.type), ["location", "buttons"], JSON.stringify(list));
    }
    assert.equal((await run([text("is parking free?")], deps)).messages.length, 1);
  });
});

describe("what WhatsApp is sent", () => {
  it("the form opens on its screen with the data, as a draft only while it is one", async () => {
    const m = only(await run([tap("book")], world(FORM).deps));
    const p = toInteractive(m) as { type: string; action: { parameters: Record<string, unknown> } };
    assert.equal(p.type, "flow");
    assert.deepEqual([p.action.parameters.flow_id, p.action.parameters.mode, (p.action.parameters.flow_action_payload as { screen: string }).screen], ["77", "draft", "BOOKING"]);
    const live = toInteractive(only(await run([tap("book")], world({ form: { id: "77", draft: false } }).deps))) as typeof p;
    assert.ok(!("mode" in live.action.parameters));
  });

  it("without buttons the same message says what to write", async () => {
    const { deps } = world(FORM);
    assert.match(plainText(only(await run([tap("rooms")], deps))), /“book King Room” or “King Room photos”/);
    assert.equal((await run([text("book King Room")], deps)).session.data.wantRoom, "King Room");
    const typed = plainText(only(await run([tap("book")], deps)));
    assert.doesNotMatch(typed, /Tap the button/);
    assert.match(typed, /Write “menu”/);
    assert.match(plainText(only(await run([text("Hi")], deps))), /Write “staff”/);
  });

  it("cards carry a photo and reply buttons", async () => {
    const p = toInteractive(only(await run([tap("rooms")], world().deps))) as { type: string; action: { cards: { card_index: number; header: { image: { link: string } }; action: { buttons: { type: string; quick_reply: { id: string } }[] } }[] } };
    assert.equal(p.type, "carousel");
    assert.deepEqual(p.action.cards.map((c) => c.card_index), [0, 1, 2]);
    const one = only(await run([tap("p_King Room")], world().deps));
    const own = toInteractive(one) as { body: { text: string }; action: { cards: { body?: unknown; action: { buttons: unknown[] } }[] } };
    assert.match(own.body.text, /^\*King Room\*/); // once, not under every photo
    assert.ok(own.action.cards.length >= 2 && own.action.cards.every((c) => !("body" in c) && c.action.buttons.length === 1));
    assert.match(plainText(one), /^\*King Room\*[^•]*write the room's name, like “book King Room”/);
    assert.deepEqual(p.action.cards[0].action.buttons.map((b) => [b.type, b.quick_reply.id]), [["quick_reply", "w_King Room"], ["quick_reply", "p_King Room"]]);
  });
});
