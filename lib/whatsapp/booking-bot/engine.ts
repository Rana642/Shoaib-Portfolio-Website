// The WhatsApp booking bot's conversation: what to say next, given where the guest is and what they just sent.
// Pure logic. The hotel (rooms, prices, booking) and the clock come in through `deps`, so the whole flow can be tested
// without a database or WhatsApp. Sending messages, saving the session and calling staff live in runner.ts.
//
// Guest flow:  menu → check-in date → nights → guests → pick a room (live price) → name → confirm → payment details →
// receipt photo → staff confirm. A guest who already has a booking (e.g. from the website) is shown it instead of the menu,
// so nobody is booked twice. "Talk to staff" is always available.
//
// When the hotel's staff make the bookings (config.staffBooks) the bot only collects: ... → name → email (may be skipped) →
// the chat goes to staff with everything the guest said. It never creates a booking or says a room is reserved. Job seekers
// and vendors get one polite answer and never reach staff.

import { addDays, findBookingRef, parseDate, parseEmail, parseGuests, parseName, parseNights, roundUp100, todayKarachi } from "./parse";

export type BotMessage =
  | { type: "text"; body: string }
  | { type: "buttons"; body: string; buttons: { id: string; title: string }[] }
  | { type: "list"; body: string; button: string; rows: { id: string; title: string; description?: string }[] };

export type Step = "existing" | "menu" | "info" | "ask_checkin" | "ask_nights" | "ask_guests" | "pick_room" | "ask_name" | "ask_email" | "confirm" | "await_receipt" | "done" | "handoff";

export type RoomOption = {
  roomId: string; name: string; total: number; perNight: number; nights: number; refundable: boolean; requiresAdvance: boolean;
  /** The stay's price before tax, as the hotel's website shows it. `total` is what the guest pays, tax included. */
  preTax?: number;
};
export type ActiveBooking = {
  bookingRef: string; status: string; checkIn: string; checkOut: string; nights: number; grandTotal: number;
  roomName: string | null; source: string | null; hasReceipt: boolean; matchedBy: "phone" | "ref";
};

export type BookingData = {
  checkIn?: string; nights?: number; adults?: number; children?: number;
  rooms?: RoomOption[]; roomId?: string; roomName?: string; total?: number; preTax?: number; requiresAdvance?: boolean;
  guestName?: string; bookingRef?: string; extra?: boolean; existing?: ActiveBooking[];
  guestEmail?: string;
  /** This person was told the chat is for bookings (a job seeker, a vendor): the bot doesn't keep answering them. */
  notGuest?: boolean;
  /** The alert staff got when the chat was handed to them; repeated until a person answers (see alertAction). */
  alert?: { at: string; text: string; tries: number };
};

export type BotSession = { step: Step; data: BookingData; strikes: number; holdUntil?: string | null };
export const newSession = (): BotSession => ({ step: "menu", data: {}, strikes: 0 });

export type ApiFail = { ok: false; error: string; existing?: ActiveBooking[] };
export type HotelApi = {
  lookup(phone: string, ref?: string): Promise<{ ok: true; bookings: ActiveBooking[] } | ApiFail>;
  quote(i: { checkIn: string; checkOut: string; adults: number; children: number }): Promise<
    { ok: true; nights: number; rooms: (RoomOption & { available: boolean; reason?: string })[] } | ApiFail
  >;
  create(i: {
    roomId: string; checkIn: string; checkOut: string; adults: number; children: number; guestName: string; guestPhone: string;
    ref: { src: string; code: string | null } | null; allowAdditional: boolean;
  }): Promise<{ ok: true; bookingRef: string; grandTotal: number | null; roomName: string | null } | ApiFail>;
  attachReceipt(ref: string, phone: string, url: string): Promise<{ ok: true } | ApiFail>;
  cancel(ref: string, phone: string): Promise<{ ok: true } | ApiFail>;
};

/** One answer the guest can ask for under "Rates & info", written from the hotel's own knowledge base and approved by the owner. */
export type InfoTopic = { title: string; body: string };

export type BotConfig = {
  hotelName: string;
  /**
   * What the guest pays to confirm: a percent of the total, the first night, or nothing ("none": pay at the hotel, the
   * booking stays pending until staff confirm it). A room the hotel says needs advance payment (a deal) is always paid
   * in full in advance, whatever this is set to.
   */
  advance: { mode: "percent" | "first_night" | "none"; value: number };
  holdMinutes: number;
  /** How to pay the advance (account numbers etc.), written by the hotel. May be empty when the mode is "none". */
  paymentText: string;
  /** The hotel's refund promise, shown wherever the guest is asked to pay in advance (e.g. "Free cancellation: 100% refund at any time."). May be empty. */
  refundNote: string;
  /** Staff make the bookings: the bot collects the details and hands the guest over, and never books by itself. */
  staffBooks?: boolean;
  /** A test: only these WhatsApp numbers (digits, with the country code) are answered. Not set: every guest is. */
  testNumbers?: string[];
  /** Where staff alerts go. */
  alertEmail?: string;
  /** This hotel's own facts (location, check-in, policies...). Empty: "Rates & info" shows the rates only. */
  info: InfoTopic[];
};

export type BotInput = {
  kind: "text" | "button" | "list" | "media" | "other";
  id?: string;
  text?: string;
  phone: string;
  profileName?: string | null;
  ref?: { src: string; code: string | null } | null;
  /** Where staff can see the chat (saved with the booking next to the receipt). */
  receiptLink?: string;
};

export type BotOutput = {
  session: BotSession;
  messages: BotMessage[];
  /** Hand the chat to staff (marks it Intervened). */
  handoff?: boolean;
  /** Tell staff something needs them now. */
  staffAlert?: string;
  /** Labels to put on (and take off) the chat, so staff can filter the inbox. */
  tags?: { add: string; remove?: string };
  /** A booking was just created (the runner records it on the chat). */
  created?: { bookingRef: string; total: number | null; roomName: string | null; checkIn: string; nights: number };
};

export type BotDeps = { api: HotelApi; now: () => Date; config: BotConfig };

const rs = (n: number) => `Rs ${Math.round(n).toLocaleString("en-US")}`;
const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);
const text = (body: string): BotMessage => ({ type: "text", body });
const buttons = (body: string, b: [string, string][]): BotMessage => ({ type: "buttons", body, buttons: b.map(([id, title]) => ({ id, title: clip(title, 20) })) });

/** Everyday words for what a topic is called. */
const TOPIC_WORDS: Record<string, string> = { address: "location", kahan: "location", nashta: "breakfast", discount: "offers", discounts: "offers", deal: "offers", deals: "offers", kids: "children", child: "children", bache: "children", bachay: "children", car: "parking", smoke: "smoking", pet: "pets", internet: "wifi", refundable: "refund", cancellation: "cancel" };
/** Things guests ask about that are inside an answer rather than in its title. */
const IN_ANSWER = new Set(["wifi", "parking", "breakfast", "smoking", "pets", "shuttle", "address"]);
/** In many titles or questions, so they say nothing about the topic. */
const VAGUE = new Set(["hotel", "room", "rooms", "and", "the", "out", "extra", "contact"]);

/** The topic a typed question is about: a word of its title ("location", "tax"), or a facility its answer names ("wifi"). -1 when none. */
function topicAsked(said: string, info: InfoTopic[]): number {
  if (/\bavailab/i.test(said)) return -1; // a guest asking for a room, whatever else is in the message
  const words = said.toLowerCase().replace(/wi-fi/g, "wifi").split(/[^a-z]+/).filter(Boolean).map((w) => TOPIC_WORDS[w] ?? w);
  const inTitle = info.findIndex((tp) => tp.title.toLowerCase().split(/[^a-z]+/).some((w) => w.length > 2 && !VAGUE.has(w) && words.some((x) => x === w || x === `${w}s` || `${x}s` === w)));
  return inTitle >= 0 ? inTitle : info.findIndex((tp) => words.some((w) => IN_ANSWER.has(w) && tp.body.toLowerCase().replace(/wi-fi/g, "wifi").includes(w)));
}

const answerTopic = (s: BotSession, topic: InfoTopic): BotOutput => ({
  session: { ...s, step: "info", strikes: 0 },
  messages: [buttons(`${topic.title}\n\n${topic.body}`, [["book", "Book a room"], ["rates", "More info"], ["staff", "Talk to staff"]])],
});

/**
 * If buttons or lists don't work on a number (or the guest just types), what they type still means the same thing.
 * Returns the id the matching button would have had.
 */
function idFromText(step: Step, said: string, s: BotSession, info: InfoTopic[]): string | undefined {
  const t = said.toLowerCase().trim();
  if (!t) return undefined;
  switch (step) {
    case "menu": return /\b(rate|rates|price|prices|rent|kitna|kiraya|tariff)\b/.test(t) && !/\bbook/.test(t) ? "rates" : undefined;
    case "existing": return /\b(receipt|screenshot|payment)\b/.test(t) ? "receipt" : /\bstatus\b/.test(t) ? "status" : /\b(another|extra|new|second|one more)\b/.test(t) ? "extra" : undefined;
    case "confirm": return /^(yes|y|confirm|confirmed|ok|okay|haan|han|ji|sure|done)\b/.test(t) ? "confirm" : /^(no|cancel|nahi|nhi)\b/.test(t) ? "cancel" : /\b(change|date|dates)\b/.test(t) ? "dates" : undefined;
    case "pick_room": {
      const i = (s.data.rooms ?? []).findIndex((r) => t.includes(r.name.toLowerCase()) || r.name.toLowerCase().includes(t));
      return i >= 0 ? `r_${i}` : undefined;
    }
    case "info": {
      if (/\b(book|booking|reserve)\b/.test(t)) return "book";
      if (/\b(rate|rates|price|prices|room|rooms|rent|kitna)\b/.test(t)) return "info_rooms";
      const i = topicAsked(t, info);
      return i >= 0 ? `i_${i}` : undefined;
    }
    case "await_receipt": return /\bcancel\b/.test(t) ? "cancel_booking" : undefined;
    case "ask_name": return undefined;
    case "ask_email": return /^(skip|no|none|nahi|nhi|nahin)\b/.test(t) && !t.includes("@") ? "skip" : undefined;
    default: return /\b(other dates|change date|different date)\b/.test(t) ? "dates" : undefined;
  }
}

const STAFF_WORDS = /\b(staff|human|agent|reception|manager|call me|talk to (someone|a person)|insaan)\b/i;
const MENU_WORDS = /^(menu|start|restart|hi|hello|hey|salam|salaam|assalam[a-z ]*|aoa|a\.?o\.?a|hlo|helo)\W*$/i;
const BOOK_WORDS = /\b(book|booking|reserve|reservation|room|kamra|kamre|rooms)\b/i;

const RATE_WORDS = /\b(rates?|prices?|rent|tariff|kitna|kitne|kiraya)\b/i;
/** Someone looking for work or selling something. Only trusted when nothing else in the message sounds like a guest. */
const NOT_GUEST_WORDS = /\b(jobs?|vacanc(y|ies)|hiring|cv|resume|internship|naukri|mulazmat|suppliers?|vendors?|wholesale|seo|digital marketing|social media marketing|software house|sponsorship)\b/i;
const GUEST_WORDS = /\b(stay|staying|nights?|raat|rehna|guests?|check.?in|available|availability|family)\b/i;
const soundsLikeNotGuest = (t: string) => NOT_GUEST_WORDS.test(t) && !BOOK_WORDS.test(t) && !RATE_WORDS.test(t) && !GUEST_WORDS.test(t);

export const TAG_QUALIFIED = "qualified";
export const TAG_NOT_GUEST = "not a guest";

/** The tax on a stay, as the website shows it: price before tax, the tax, the total. Null when the hotel sent no pre-tax price. */
const taxOf = (r: { preTax?: number; total: number }) => (r.preTax && r.total > r.preTax ? { tax: Math.round(r.total - r.preTax), pct: Math.round(((r.total - r.preTax) / r.preTax) * 100) } : null);

/** What the guest pays now. A deal that needs advance payment is paid in full; "none" means pay at the hotel (0). */
export const advanceFor = (cfg: BotConfig, total: number, nights: number, requiresAdvance = false) => {
  if (requiresAdvance) return Math.round(total);
  if (cfg.advance.mode === "none") return 0;
  const raw = cfg.advance.mode === "first_night" ? total / Math.max(1, nights) : (total * cfg.advance.value) / 100;
  return Math.min(total, roundUp100(raw));
};

const statusWord = (s: string) => ({ pending: "waiting for confirmation", confirmed: "confirmed", checked_in: "checked in" })[s] ?? s;

function describeExisting(list: ActiveBooking[]): string {
  return list
    .map((b) =>
      b.matchedBy === "ref"
        ? `Booking ${b.bookingRef}: ${day(b.checkIn)} to ${day(b.checkOut)}, ${statusWord(b.status)}.`
        : `Booking ${b.bookingRef}${b.roomName ? ` (${b.roomName})` : ""}: ${day(b.checkIn)} to ${day(b.checkOut)}, ${b.nights} night${b.nights > 1 ? "s" : ""}, ${rs(b.grandTotal)}. Status: ${statusWord(b.status)}${b.status === "pending" ? (b.hasReceipt ? " (we have your receipt)" : "") : ""}.`
    )
    .join("\n");
}

function menu(cfg: BotConfig): BotMessage {
  return buttons(`Welcome to ${cfg.hotelName}! How can I help you?`, [["book", "Book a room"], ["rates", "Rates & info"], ["staff", "Talk to staff"]]);
}

const strike = (s: BotSession, ok: boolean): BotSession => ({ ...s, strikes: ok ? 0 : s.strikes + 1 });
const handoffOutput = (s: BotSession, why: string): BotOutput => ({
  session: { ...s, step: "handoff", strikes: 0 },
  messages: [text("Our team will reply to you here shortly. Thank you for your patience.")],
  handoff: true,
  staffAlert: why,
});

const guestsWord = (d: BookingData) => `${d.adults} adult${d.adults! > 1 ? "s" : ""}${d.children ? `, ${d.children} child${d.children > 1 ? "ren" : ""}` : ""}`;

/** Everything the guest has told us so far, one line each: for the guest to check and for staff to book from. */
function requestLines(d: BookingData): string[] {
  const lines: string[] = [];
  if (d.guestName) lines.push(`Name: ${d.guestName}`);
  if (d.checkIn) lines.push(d.nights ? `Dates: ${day(d.checkIn)} to ${day(addDays(d.checkIn, d.nights))} (${d.nights} night${d.nights > 1 ? "s" : ""})` : `Check-in: ${day(d.checkIn)}`);
  if (d.adults) lines.push(`Guests: ${guestsWord(d)}`);
  if (d.roomName) lines.push(`Room: ${d.roomName}`);
  if (d.total) lines.push(`Total: ${rs(d.total)}, taxes included`);
  if (d.guestEmail) lines.push(`Email: ${d.guestEmail}`);
  return lines;
}

const askEmail = (s: BotSession): BotOutput => ({
  session: { ...s, step: "ask_email", strikes: 0 },
  messages: [buttons("What is your email? Our team will use it for your booking.", [["skip", "Skip"]])],
});

/** Staff-made bookings: the guest's answers are complete, so a person takes over from here. */
function passToStaff(s: BotSession): BotOutput {
  const d = s.data;
  return {
    session: { ...s, step: "handoff", strikes: 0 },
    messages: [text(`Thank you, ${d.guestName}. I have passed your request to our booking team:\n\n${requestLines(d).join("\n")}\n\nThey will reply here to confirm the room and complete your booking. Your room is not booked yet. If anything above is wrong, just write it here.`)],
    handoff: true,
    staffAlert: `New booking request: ${d.guestName}${d.requiresAdvance ? "\nThis room's offer is paid in full in advance." : ""}${d.extra ? "\nThe guest already has a booking and wants another room." : ""}`,
    tags: { add: TAG_QUALIFIED, remove: TAG_NOT_GUEST },
  };
}

/** Start (or restart) a conversation: look up an existing booking first, so nobody is booked twice. */
async function start(input: BotInput, deps: BotDeps, refInText?: string): Promise<BotOutput> {
  const found = await deps.api.lookup(input.phone, refInText);
  const list = found.ok ? found.bookings : [];
  if (list.length) {
    const own = list.some((b) => b.matchedBy === "phone");
    // A guest in the hotel right now needs a person, not a menu.
    const inHouse = list.find((b) => b.matchedBy === "phone" && b.status === "checked_in");
    if (deps.config.staffBooks && inHouse) return handoffOutput({ step: "menu", data: {}, strikes: 0 }, `A guest staying now needs help (booking ${inHouse.bookingRef}).`);
    const opts: [string, string][] = own
      ? [list.some((b) => b.status === "pending" && !b.hasReceipt) && deps.config.advance.mode !== "none" ? ["receipt", "Send receipt"] : ["status", "Booking status"], ["extra", "Another room"], ["staff", "Talk to staff"]]
      : [["staff", "Talk to staff"], ["extra", "New booking"]];
    return {
      session: { step: "existing", data: { existing: list }, strikes: 0 },
      messages: [buttons(`Hello! I can see your booking:\n${describeExisting(list)}\n\nWhat would you like to do?`, opts)],
    };
  }
  // Someone whose first words are already a booking request is asked for the date straight away.
  if (input.kind === "text" && BOOK_WORDS.test(input.text ?? "") && !MENU_WORDS.test((input.text ?? "").trim())) return askCheckin({ step: "menu", data: {}, strikes: 0 });
  // A first message that asks something the hotel has answered gets the answer, not a menu.
  const asked = deps.config.staffBooks && input.kind === "text" ? topicAsked(input.text ?? "", deps.config.info) : -1;
  if (asked >= 0 && !RATE_WORDS.test(input.text ?? "")) return answerTopic({ step: "menu", data: {}, strikes: 0 }, deps.config.info[asked]);
  // "What are your rates?" as the first message gets the rates, not a menu.
  if (deps.config.staffBooks && input.kind === "text" && RATE_WORDS.test(input.text ?? "")) return ratesInfo({ step: "menu", data: {}, strikes: 0 }, deps);
  return { session: { step: "menu", data: {}, strikes: 0 }, messages: [menu(deps.config)] };
}

const askCheckin = (s: BotSession): BotOutput => ({
  session: { ...s, step: "ask_checkin", strikes: 0 },
  messages: [text("What is your check-in date? You can write it like 5 Dec, 05/12 or tomorrow.")],
});

/** "Rates & info": this hotel's own topics (plus the live rates). With no topics written, straight to the rates. */
async function infoList(s: BotSession, deps: BotDeps): Promise<BotOutput> {
  const topics = deps.config.info;
  if (!topics.length) return ratesInfo(s, deps);
  return {
    session: { ...s, step: "info", strikes: 0 },
    messages: [{
      type: "list",
      body: "What would you like to know?",
      button: "Choose a topic",
      rows: [{ id: "info_rooms", title: "Rooms & rates", description: "Live price per night" }, ...topics.slice(0, 9).map((t, i) => ({ id: `i_${i}`, title: clip(t.title, 24) }))],
    }],
  };
}

async function ratesInfo(s: BotSession, deps: BotDeps): Promise<BotOutput> {
  const checkIn = addDays(todayKarachi(deps.now()), 1);
  const q = await deps.api.quote({ checkIn, checkOut: addDays(checkIn, 1), adults: 2, children: 0 });
  if (!q.ok && deps.config.staffBooks) return handoffOutput(s, "Guest asked for the rates, but the bot could not load them.");
  if (!q.ok) return { session: s, messages: [buttons("I couldn't load the rates just now. Would you like to book, or talk to our staff?", [["book", "Book a room"], ["staff", "Talk to staff"]])] };
  // Like the website: the rate before tax, with the tax percent on top.
  const taxed = q.rooms.some((r) => taxOf(r));
  const lines = q.rooms.map((r) => { const t = taxOf(r); return t ? `• ${r.name}: ${rs(Math.round((r.preTax ?? 0) / Math.max(1, r.nights)))} per night + ${t.pct}% tax` : `• ${r.name}: ${rs(r.perNight)} per night`; }).join("\n");
  return {
    session: { ...s, step: deps.config.info.length ? "info" : "menu", strikes: 0 },
    messages: [buttons(`Our rooms (price per night for 2 guests${taxed ? ", before tax" : ", taxes included"}):\n${lines}\n\nPrices can change with dates and offers. Shall I check your dates?`, [["book", "Book a room"], ...(deps.config.info.length ? ([["rates", "More info"]] as [string, string][]) : []), ["staff", "Talk to staff"]])],
  };
}

async function runQuote(s: BotSession, deps: BotDeps): Promise<BotOutput> {
  const d = s.data;
  const checkOut = addDays(d.checkIn!, d.nights!);
  const q = await deps.api.quote({ checkIn: d.checkIn!, checkOut, adults: d.adults!, children: d.children ?? 0 });
  if (!q.ok) {
    if (deps.config.staffBooks) return handoffOutput(s, "Guest wants to book, but the bot could not load the rooms.");
    return { session: { ...s, step: "ask_checkin" }, messages: [buttons(`Sorry, I couldn't check the rooms right now (${clip(q.error, 80)}).`, [["staff", "Talk to staff"], ["dates", "Try again"]])] };
  }
  const open = q.rooms.filter((r) => r.available).sort((a, b) => a.total - b.total).slice(0, 10);
  // Not sold out, but no single room fits the group (a family that needs two rooms): that is a guest for staff.
  if (!open.length && deps.config.staffBooks && q.rooms.some((r) => /^sleeps/i.test(r.reason ?? ""))) {
    return handoffOutput({ ...s, data: d }, "Guest wants to book, but no free room fits the whole group. They may need more than one room.");
  }
  if (!open.length) {
    return { session: { ...s, step: "ask_checkin", strikes: 0 }, messages: [buttons(`Sorry, we have no room for ${day(d.checkIn!)} to ${day(checkOut)} for ${d.adults} guest${d.adults! > 1 ? "s" : ""}. Would you like other dates?`, [["dates", "Other dates"], ["staff", "Talk to staff"]])] };
  }
  const rooms: RoomOption[] = open.map(({ roomId, name, total, perNight, nights, refundable, requiresAdvance, preTax }) => ({ roomId, name, total, perNight, nights, refundable, requiresAdvance, preTax }));
  return {
    session: { ...s, step: "pick_room", strikes: 0, data: { ...d, rooms } },
    messages: [{
      type: "list",
      body: `Available for ${day(d.checkIn!)} to ${day(checkOut)} (${d.nights} night${d.nights! > 1 ? "s" : ""}). Please choose a room:`,
      button: "Choose a room",
      rows: rooms.map((r, i) => {
        const t = taxOf(r);
        return { id: `r_${i}`, title: clip(r.name, 24), description: t ? `${rs(r.preTax!)} + ${rs(t.tax)} tax = ${rs(r.total)}` : `${rs(r.total)} total, taxes included` };
      }),
    }],
  };
}

function summary(s: BotSession, deps: BotDeps): BotOutput {
  const d = s.data;
  const advance = advanceFor(deps.config, d.total!, d.nights!, d.requiresAdvance);
  const checkOut = addDays(d.checkIn!, d.nights!);
  const t = taxOf({ preTax: d.preTax, total: d.total! });
  const money = t ? `Room: ${rs(d.preTax!)}\nTax (${t.pct}%): ${rs(t.tax)}\nTotal: ${rs(d.total!)}` : `Total: ${rs(d.total!)} (taxes included)`;
  const refund = deps.config.refundNote.trim();
  const pay = (advance <= 0 ? "Payment: at the hotel" : d.requiresAdvance ? `Payment in advance: ${rs(advance)} (this offer is paid in full in advance)` : `Advance to confirm: ${rs(advance)}`) + (refund ? `\n${refund}` : "");
  return {
    session: { ...s, step: "confirm", strikes: 0 },
    messages: [buttons(
      `Please check your booking:\n\n${d.roomName}\n${day(d.checkIn!)} to ${day(checkOut)} (${d.nights} night${d.nights! > 1 ? "s" : ""})\n${d.adults} adult${d.adults! > 1 ? "s" : ""}${d.children ? `, ${d.children} child${d.children > 1 ? "ren" : ""}` : ""}\nName: ${d.guestName}\n${money}\n${pay}`,
      [["confirm", "Confirm booking"], ["dates", "Change dates"], ["cancel", "Cancel"]]
    )],
  };
}

async function createBooking(s: BotSession, input: BotInput, deps: BotDeps): Promise<BotOutput> {
  const d = s.data;
  const checkOut = addDays(d.checkIn!, d.nights!);
  const r = await deps.api.create({
    roomId: d.roomId!, checkIn: d.checkIn!, checkOut, adults: d.adults!, children: d.children ?? 0,
    guestName: d.guestName!, guestPhone: input.phone, ref: input.ref ?? null, allowAdditional: d.extra === true,
  });
  if (!r.ok) {
    if (r.error === "duplicate" && r.existing?.length) {
      return {
        session: { step: "existing", data: { existing: r.existing }, strikes: 0 },
        messages: [buttons(`You already have a booking for these dates:\n${describeExisting(r.existing)}\n\nI have not made a second one.`, [["receipt", "Send receipt"], ["extra", "Another room"], ["staff", "Talk to staff"]])],
      };
    }
    return { session: { ...s, strikes: s.strikes + 1 }, messages: [buttons(`Sorry, I couldn't complete the booking: ${clip(r.error, 120)}. Please try again or talk to our staff.`, [["confirm", "Try again"], ["staff", "Talk to staff"]])] };
  }
  const total = r.grandTotal ?? d.total ?? 0;
  const advance = advanceFor(deps.config, total, d.nights!, d.requiresAdvance);
  const created = { bookingRef: r.bookingRef, total: r.grandTotal, roomName: r.roomName ?? d.roomName ?? null, checkIn: d.checkIn!, nights: d.nights! };
  // Pay at the hotel: nothing to wait for. The booking stays pending until staff confirm it (and the guest is told then).
  if (advance <= 0) {
    return {
      session: { step: "done", data: { ...d, bookingRef: r.bookingRef }, strikes: 0 },
      messages: [text(`Your room is reserved. Booking ref: ${r.bookingRef}\n\nYou pay at the hotel when you arrive. Our team will confirm your booking shortly and message you here.`)],
      staffAlert: `New WhatsApp booking ${r.bookingRef} (pay at the hotel). Please confirm it.`,
      created,
    };
  }
  const holdUntil = new Date(deps.now().getTime() + deps.config.holdMinutes * 60_000).toISOString();
  const how = deps.config.paymentText.trim();
  const refundLine = deps.config.refundNote.trim() ? `\n\n${deps.config.refundNote.trim()}` : "";
  return {
    session: { step: "await_receipt", data: { ...d, bookingRef: r.bookingRef }, strikes: 0, holdUntil },
    messages: [
      text(
        how
          ? `Your room is reserved. Booking ref: ${r.bookingRef}\n\nTo confirm it, please pay ${d.requiresAdvance ? "the full amount" : "the advance"} of ${rs(advance)} within ${deps.config.holdMinutes} minutes:\n\n${how}\n\nThen send the payment receipt photo here.${refundLine}`
          : `Your room is reserved. Booking ref: ${r.bookingRef}\n\nTo confirm it, ${rs(advance)} is to be paid in advance. Our team will send you the payment details here shortly.${refundLine}`
      ),
    ],
    staffAlert: `New WhatsApp booking ${r.bookingRef}, waiting for the advance.`,
    // With no payment details written, a person must send them.
    ...(how ? {} : { handoff: true }),
    created,
  };
}

/** One step of the conversation. Never throws on bad guest input; hotel API failures become polite messages. */
export async function handle(session: BotSession | null, input: BotInput, deps: BotDeps): Promise<BotOutput> {
  const out = await nextStep(session, input, deps);
  if (!deps.config.staffBooks || !out.staffAlert) return out;
  // Staff book from the alert, so it carries the guest's number and every answer so far.
  return { ...out, staffAlert: [out.staffAlert, ...requestLines(out.session.data), `WhatsApp: +${input.phone.replace(/\D/g, "")}`].join("\n") };
}

async function nextStep(session: BotSession | null, input: BotInput, deps: BotDeps): Promise<BotOutput> {
  const s: BotSession = session ?? newSession();
  const said = (input.text ?? "").trim();
  const id = input.id ?? (input.kind === "text" ? idFromText(s.step, said, s, deps.config.info) : undefined);
  const wantsStaff = id === "staff" || (input.kind === "text" && STAFF_WORDS.test(said) && !(s.step === "ask_email" && said.includes("@")));

  // Staff took over: the bot stays quiet until the guest asks for the menu.
  if (s.step === "handoff") {
    if (id === "menu" || (input.kind === "text" && /^menu\W*$/i.test(said))) return start(input, deps);
    return { session: s, messages: [] };
  }
  // Before "talk to staff": a vendor asking for the manager is still a vendor.
  if (deps.config.staffBooks && input.kind === "text" && (!session || s.step === "menu" || s.step === "done")) {
    if (soundsLikeNotGuest(said)) {
      if (s.data.notGuest) return { session: s, messages: [] };
      return {
        session: { step: "menu", data: { notGuest: true }, strikes: 0 },
        messages: [buttons("Thank you for your message. This chat is for room bookings. The hotel has your message and will contact you if needed.", [["book", "Book a room"]])],
        tags: { add: TAG_NOT_GUEST },
      };
    }
    // Still the same job seeker or vendor: stay quiet unless they now ask for something a guest would.
    if (s.data.notGuest && !id && !wantsStaff && !BOOK_WORDS.test(said) && !MENU_WORDS.test(said)) return { session: s, messages: [] };
  }
  if (wantsStaff) return handoffOutput(s, s.step === "await_receipt" ? `Guest of booking ${s.data.bookingRef} asked for staff.` : "Guest asked to talk to staff.");

  // A new conversation, or the guest greets again after finishing.
  // (A button or list tap with no saved session is an answer to an older menu: it is handled as the menu step.)
  if ((!session && input.kind !== "button" && input.kind !== "list") || s.step === "done" || (input.kind === "text" && MENU_WORDS.test(said) && (s.step === "menu" || s.step === "existing"))) {
    const refInText = findBookingRef(input.text) ?? undefined;
    // A first message that is already a booking request goes straight to the questions, unless a booking exists.
    return start(input, deps, refInText);
  }

  switch (s.step) {
    case "existing": {
      if (id === "receipt") {
        const own = (s.data.existing ?? []).find((b) => b.matchedBy === "phone" && b.status === "pending");
        if (!own) return { session: s, messages: [text("I could not find an unpaid booking for this number. Please talk to our staff.")] };
        return { session: { step: "await_receipt", data: { bookingRef: own.bookingRef, checkIn: own.checkIn, nights: own.nights }, strikes: 0, holdUntil: s.holdUntil ?? null }, messages: [text(`Please send the payment receipt photo for booking ${own.bookingRef} here.`)] };
      }
      if (id === "status") return { session: s, messages: [buttons(describeExisting(s.data.existing ?? []), [["extra", "Another room"], ["staff", "Talk to staff"]])] };
      if (id === "extra") return askCheckin({ ...s, data: { extra: true } });
      const st = strike(s, false);
      if (st.strikes >= 3) return handoffOutput(st, "Guest is stuck on the existing-booking question.");
      return { session: st, messages: [buttons(`${describeExisting(s.data.existing ?? [])}\n\nPlease choose an option.`, [["status", "Booking status"], ["extra", "Another room"], ["staff", "Talk to staff"]])] };
    }

    case "menu": {
      if (id === "book" || (input.kind === "text" && BOOK_WORDS.test(said))) return askCheckin(s);
      if (id === "rates") return infoList(s, deps);
      const asked = deps.config.staffBooks && input.kind === "text" ? topicAsked(said, deps.config.info) : -1;
      if (asked >= 0) return answerTopic(s, deps.config.info[asked]);
      const st = strike(s, false);
      if (deps.config.staffBooks) {
        if (st.strikes >= 3) return handoffOutput(st, "The bot could not understand this guest.");
        if (st.strikes === 2) return { session: st, messages: [buttons("I can help you book a room, share our rates and hotel information, or connect you with our staff.", [["book", "Book a room"], ["rates", "Rates & info"], ["staff", "Talk to staff"]])] };
      } else if (st.strikes >= 2) return { session: { ...st, strikes: 0 }, messages: [buttons("I can help you book a room, share our rates and hotel information, or connect you with our staff.", [["book", "Book a room"], ["rates", "Rates & info"], ["staff", "Talk to staff"]])] };
      return { session: st, messages: [menu(deps.config)] };
    }

    case "info": {
      if (id === "book") return askCheckin(s);
      if (id === "rates") return infoList(s, deps);
      if (id === "info_rooms") return ratesInfo(s, deps);
      const n = id?.match(/^i_(\d+)$/) ? Number(id.slice(2)) : -1;
      const topic = deps.config.info[n];
      if (!topic) {
        const st = strike(s, false);
        if (st.strikes >= 3) return handoffOutput(st, "Guest could not pick an info topic.");
        return { session: st, messages: [text("Please choose a topic from the list (tap Choose a topic), or tap Book a room.")] };
      }
      return answerTopic(s, topic);
    }

    case "ask_checkin": {
      if (id === "dates") return askCheckin(s);
      const date = input.kind === "text" ? parseDate(said, deps.now()) : null;
      if (!date) {
        const st = strike(s, false);
        if (st.strikes >= 3) return handoffOutput(st, "Guest could not give a check-in date.");
        return { session: st, messages: [text("Sorry, I did not understand that date. Please write the check-in date like 5 Dec or 05/12 (it must be today or later).")] };
      }
      return {
        session: { ...s, step: "ask_nights", strikes: 0, data: { ...s.data, checkIn: date } },
        messages: [buttons(`Check-in ${day(date)}. How many nights will you stay?`, [["n_1", "1 night"], ["n_2", "2 nights"], ["n_3", "3 nights"]]), text("For a longer stay, just type the number of nights.")],
      };
    }

    case "ask_nights": {
      if (id === "dates") return askCheckin(s);
      const n = id?.match(/^n_(\d+)$/) ? Number(id.slice(2)) : input.kind === "text" ? parseNights(said) : null;
      if (!n) {
        const st = strike(s, false);
        if (st.strikes >= 3) return handoffOutput(st, "Guest could not give the number of nights.");
        return { session: st, messages: [text("Please tell me the number of nights as a number, for example 2.")] };
      }
      return {
        session: { ...s, step: "ask_guests", strikes: 0, data: { ...s.data, nights: n } },
        messages: [{
          type: "list",
          body: `${n} night${n > 1 ? "s" : ""}. How many guests will stay?`,
          button: "Choose guests",
          rows: [
            { id: "g_1_0", title: "1 adult" }, { id: "g_2_0", title: "2 adults" }, { id: "g_3_0", title: "3 adults" }, { id: "g_4_0", title: "4 adults" },
            { id: "g_2_1", title: "2 adults + 1 child" }, { id: "g_2_2", title: "2 adults + 2 children" },
          ],
        }, text("Or type it, like 3 adults 2 children.")],
      };
    }

    case "ask_guests": {
      if (id === "dates") return askCheckin(s);
      const g = parseGuests({ id, text: input.kind === "text" ? said : undefined });
      if (!g) {
        const st = strike(s, false);
        if (st.strikes >= 3) return handoffOutput(st, "Guest could not give the number of guests.");
        return { session: st, messages: [text("Please tell me how many guests, for example 2 adults or 2 adults 1 child.")] };
      }
      return runQuote({ ...s, data: { ...s.data, adults: g.adults, children: g.children } }, deps);
    }

    case "pick_room": {
      const idx = id?.match(/^r_(\d+)$/) ? Number(id.slice(2)) : -1;
      const room = s.data.rooms?.[idx];
      if (!room) {
        const st = strike(s, false);
        if (st.strikes >= 3) return handoffOutput(st, "Guest could not choose a room.");
        return { session: st, messages: [text("Please choose one of the rooms from the list (tap Choose a room).")] };
      }
      const data = { ...s.data, roomId: room.roomId, roomName: room.name, total: room.total, preTax: room.preTax, requiresAdvance: room.requiresAdvance };
      const ask = input.profileName && parseName(input.profileName);
      return {
        session: { ...s, step: "ask_name", strikes: 0, data },
        messages: ask
          ? [buttons(`${room.name}. What name should the booking be in?`, [["use_name", `Use ${clip(ask, 14)}`]]), text("Or type the guest's full name.")]
          : [text(`${room.name}. Please type the guest's full name for the booking.`)],
      };
    }

    case "ask_name": {
      const name = id === "use_name" ? (input.profileName ? parseName(input.profileName) : null) : input.kind === "text" ? parseName(said) : null;
      if (!name) {
        const st = strike(s, false);
        if (st.strikes >= 3) return handoffOutput(st, "Guest could not give a name.");
        return { session: st, messages: [text("Please type the guest's full name (letters only).")] };
      }
      const named = { ...s, data: { ...s.data, guestName: name } };
      if (deps.config.staffBooks) return askEmail(named);
      return summary(named, deps);
    }

    case "ask_email": {
      if (id === "dates") return askCheckin({ ...s, data: { ...s.data, rooms: undefined } });
      if (id === "skip") return passToStaff(s);
      const email = input.kind === "text" ? parseEmail(said) : null;
      if (email) return passToStaff({ ...s, data: { ...s.data, guestEmail: email } });
      const st = strike(s, false);
      // The email is a nice-to-have: a guest is never lost over it.
      if (st.strikes >= 2) return passToStaff(s);
      return { session: st, messages: [buttons("That does not look like an email address. Please write it again, or tap Skip.", [["skip", "Skip"]])] };
    }

    case "confirm": {
      if (id === "dates") return askCheckin({ ...s, data: { ...s.data, rooms: undefined } });
      if (id === "cancel") return { session: { step: "done", data: {}, strikes: 0 }, messages: [text("No problem, nothing has been booked. Message us any time to book.")] };
      // The number was switched to staff booking while this guest was looking at the bot's own summary.
      if (id === "confirm" && deps.config.staffBooks) return askEmail(s);
      if (id === "confirm") return createBooking(s, input, deps);
      const st = strike(s, false);
      if (st.strikes >= 3) return handoffOutput(st, "Guest did not confirm the booking.");
      return { session: st, messages: [buttons("Please tap Confirm booking to reserve the room, or choose another option.", [["confirm", "Confirm booking"], ["dates", "Change dates"], ["cancel", "Cancel"]])] };
    }

    case "await_receipt": {
      const ref = s.data.bookingRef!;
      if (id === "cancel_booking") {
        const r = await deps.api.cancel(ref, input.phone);
        return { session: { step: "done", data: {}, strikes: 0 }, messages: [text(r.ok ? `Booking ${ref} has been released. Message us any time to book again.` : "I could not release the booking just now. Our staff will help you.")], staffAlert: r.ok ? undefined : `Guest tried to cancel ${ref} but it failed.` };
      }
      if (input.kind === "media") {
        const r = await deps.api.attachReceipt(ref, input.phone, input.receiptLink ?? "https://adsbyshoaib.com");
        if (!r.ok) return { session: s, messages: [text("I could not save the receipt just now. Please send it once more, or talk to our staff.")] };
        return {
          session: { step: "done", data: { bookingRef: ref }, strikes: 0 },
          messages: [text(`Thank you! We have your receipt for booking ${ref}. Our team will confirm it shortly and message you here.`)],
          staffAlert: `Receipt received for booking ${ref}. Please verify the payment and confirm.`,
          // Staff must now check the payment: the chat shows as Intervened until they resolve it.
          handoff: true,
        };
      }
      return { session: s, messages: [buttons(`Booking ${ref} is waiting for the advance payment. Please send the payment receipt photo here.`, [["staff", "Talk to staff"], ["cancel_booking", "Cancel booking"]])] };
    }
  }
  return { session: s, messages: [] };
}
