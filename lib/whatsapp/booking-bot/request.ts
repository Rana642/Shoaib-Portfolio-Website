// The conversation when the hotel's staff make the bookings (config.staffBooks): the bot answers questions, collects one
// booking request and hands it to staff. It never creates a booking or says a room is reserved.
//
//   main menu ─ Book a room: one form (or one typed message) → a free room at the live price → check and send → staff
//             ─ Rooms & photos ─ Hotel info ─ Talk to staff
//
// Rules this file keeps:
// - One answer, one message. Hints go in its footer.
// - No WhatsApp lists: they open as a popup. Three buttons at most, and what doesn't fit is a number or a word to write.
// - WhatsApp greys out a tapped button for good, so every answer carries its own way on: continue the booking, more info,
//   the main menu. A tap on ANY older message still works, whatever step the guest is at.
// - What the guest has told us is kept while they look at something else. The bot asks only for what is missing.
// - After the hand-over the bot still answers questions until a person writes (orchestrator.ts silences it then), but what
//   it doesn't understand it leaves to staff.
// - Job seekers and vendors get one polite answer and never reach staff.

import {
  type ActiveBooking,
  BOOK_WORDS, buttons, clip, day, describeExisting, guestsWord, MENU_WORDS, newSession, RATE_WORDS, requestLines, rs, soundsLikeNotGuest, STAFF_WORDS,
  strike, TAG_NOT_GUEST, TAG_QUALIFIED, taxOf, text, topicAsked,
  type BookingData, type BotDeps, type BotInput, type BotMessage, type BotOutput, type BotSession, type RoomOption, type Step,
} from "./common";
import { readDetails, type Asked, type Details } from "./details";
import { formData, readForm } from "./form";
import { forStaff, THANKS, wantsCancel, wantsChange, wantsMany } from "./intents";
import { addDays, findBookingRef, parseGuests, todayKarachi } from "./parse";

const PHOTO_WORDS = /\b(photos?|pics?|pictures?|images?|tasv?w?ee?r\w*)\b/i;
const WANTS_ROOM = /\b(need|want|looking for|chahiye|chahie|require|available|availability|book|booking|reserve|reservation)\b/i;
const YES = /^(yes|y|send|confirm|confirmed|ok|okay|haan|han|ji|jee|sure|done|theek|thek|thik|sahi|bhej|kar|book)(\s+(please|pls|it|send|hai|he|han|haan|ji|jee|request|bhej|kar|do|dein|dain|den|dijiye|ok|theek|confirm|sahi))*\W*$/i;
const NO = /^(no|cancel|nahi|nhi|change|edit)\b/i;
const CHANGE = /^(change|edit)\b/i;
const NEW = /^((start|make|book)\s+)?(a\s+)?new (booking|request|room)\b/i;

const BOOKING_STEPS: Step[] = ["ask_details", "ask_checkin", "ask_nights", "ask_guests", "pick_room", "ask_name", "confirm"];
const started = (d: BookingData) => !d.sent && !!(d.checkIn || d.nights || d.adults || d.wantRoom || d.roomId);
const nightsWord = (n: number) => `${n} night${n > 1 ? "s" : ""}`;

const MENU_HINT = "Write “menu” to see all options.";
/** Photo cards have no room for these buttons, so the way back is written. */
const cardsHint = (d: BookingData) => (started(d) ? "Write “continue” to go back to your booking." : MENU_HINT);
const CONTINUE = /^(continue|resume|go back|back|wapis|wapas)\b/i;

/** The way on after an answer: back to the booking (or into one), another question, the main menu. */
const wayOn = (d: BookingData): [string, string][] => [started(d) ? ["resume", "Continue booking"] : ["book", "Book a room"], ["rates", "More info"], ["menu", "Main menu"]];

const say = (s: BotSession, message: BotMessage, step: Step = s.step): BotOutput => ({ session: { ...s, step, strikes: 0 }, messages: [message] });

const toStaff = (s: BotSession, why: string, reason = "Our team will reply to you here shortly. Thank you for your patience."): BotOutput => ({
  session: { ...s, step: "handoff", strikes: 0 },
  messages: [buttons(`${reason}\n\nUntil then you can ${started(s.data) ? "go on with your booking or " : ""}look at our rooms and hotel information.`, [started(s.data) ? ["resume", "Continue booking"] : ["rooms", "Rooms & photos"], ["rates", "Hotel info"], ["menu", "Main menu"]])],
  handoff: true,
  staffAlert: why,
});

// ── The menu and the answers ────────────────────────────────────────────────────────────────────────────────────────

const greeting = (deps: BotDeps): BotMessage =>
  buttons(`*Welcome to ${deps.config.hotelName}!*\n\nHow can we help you?`, [["book", "Book a room"], ["rooms", "Rooms & photos"], ["rates", "Hotel info"]], {
    ...(deps.config.hotelPhoto ? { image: deps.config.hotelPhoto } : {}),
    footer: "Write “staff” any time to talk to a person.",
  });

function mainMenu(s: BotSession): BotOutput {
  const going = started(s.data);
  return say(s, buttons(`*Main menu*\n\nWhat would you like to do?${going ? "\n\nTo start again, write “new booking”." : ""}`, [going ? ["resume", "Continue booking"] : ["book", "Book a room"], ["rooms", "Rooms & photos"], ["rates", "Hotel info"]], {
    footer: "Write “staff” any time to talk to a person.",
  }));
}

/** What guests ask most gets the buttons; every topic has a number. */
const ASKED_MOST = /\b(location|address|offers?|payment)\b/i;

function infoList(s: BotSession, deps: BotDeps): Promise<BotOutput> | BotOutput {
  const topics = deps.config.info;
  if (!topics.length) return ratesInfo(s, deps);
  const rows: [string, string][] = [["info_rooms", "Rooms & rates"], ...topics.map((t, i): [string, string] => [`i_${i}`, t.title])];
  const first = rows.filter(([, title]) => ASKED_MOST.test(title));
  const tap = [...first, ...rows.filter((row) => !first.includes(row))].slice(0, 3);
  const body = `*Hotel info*\n\n${rows.map(([, title], i) => `${i + 1}. ${title}`).join("\n")}\n\nTap a button, or write a number from the list.`;
  return say({ ...s, data: { ...s.data, infoOpen: true } }, buttons(body, tap, { footer: MENU_HINT }));
}

/** The topic behind a number written under the hotel info. */
function infoNumber(said: string, deps: BotDeps): string | null {
  const n = Number(said.match(/^(\d{1,2})\W*$/)?.[1] ?? 0);
  return n === 1 ? "info_rooms" : deps.config.info[n - 2] ? `i_${n - 2}` : null;
}

function answer(s: BotSession, deps: BotDeps, i: number): BotOutput {
  const { title, body } = deps.config.info[i];
  const out = say(s, buttons(`*${title}*\n\n${body}`, wayOn(s.data)));
  const { pin } = deps.config;
  // The one answer in two messages: WhatsApp has no pin with text and buttons. The buttons stay at the bottom.
  if (!pin || !/\b(location|address)\b/i.test(title)) return out;
  return { ...out, messages: [{ type: "location", pin, body: `📍 ${pin.name}\nhttps://www.google.com/maps/search/?api=1&query=${pin.latitude},${pin.longitude}` }, ...out.messages] };
}

/** One night from tomorrow, for two: what "our rates" means before the guest has given any dates. */
function tomorrowsRooms(deps: BotDeps) {
  const checkIn = addDays(todayKarachi(deps.now()), 1);
  return deps.api.quote({ checkIn, checkOut: addDays(checkIn, 1), adults: 2, children: 0 });
}
const perNight = (r: RoomOption) => {
  const t = taxOf(r);
  return t ? `${rs((r.preTax ?? 0) / Math.max(1, r.nights))} per night + ${t.pct}% tax` : `${rs(r.perNight)} per night, taxes included`;
};

async function ratesInfo(s: BotSession, deps: BotDeps): Promise<BotOutput> {
  const q = await tomorrowsRooms(deps);
  if (!q.ok) return s.step === "handoff" ? say(s, text("Our team will send you the rates here shortly.")) : toStaff(s, "Guest asked for the rates, but the bot could not load them.");
  return say(s, buttons(`*Our rooms*\n\n${q.rooms.map((r) => `• ${r.name}: ${perNight(r)}`).join("\n")}\n\nPrices can change with your dates and offers.`, [wayOn(s.data)[0], ["rooms", "See photos"], ["menu", "Main menu"]]));
}

/** The room a guest means: its name, or the one word that sets it apart ("king", "triple"). */
function roomNamed(said: string, names: string[]): string | undefined {
  const t = said.toLowerCase();
  const plain = /^(rooms?|suites?|standard|executive|deluxe|family|the|with|bed|beds)$/;
  return names.find((n) => t.includes(n.toLowerCase())) ?? names.find((n) => n.toLowerCase().split(/[^a-z]+/).some((w) => w.length > 2 && !plain.test(w) && new RegExp(`\\b${w}\\b`).test(t)));
}
const sameRoom = (a: string, b: string) => a.toLowerCase().includes(b.toLowerCase()) || b.toLowerCase().includes(a.toLowerCase());
const roomNames = (s: BotSession, deps: BotDeps) => [...new Set([...(s.data.rooms ?? []).map((r) => r.name), ...(deps.config.photos ?? []).map((p) => p.room)])];

/** Every room as a card with its photo and price; or all the photos of one room, its name once above them. */
async function photos(s: BotSession, deps: BotDeps, room?: string): Promise<BotOutput> {
  const all = deps.config.photos ?? [];
  const names = [...new Set(all.map((p) => p.room))];
  const book = (name: string) => ({ id: `w_${name}`, title: "Book this room" });
  if (room) {
    const own = all.filter((p) => sameRoom(p.room, room)).slice(0, 10);
    if (own.length >= 2) return say(s, { type: "cards", body: `*${own[0].room}*\n\n${cardsHint(s.data)}`, cards: own.map((p) => ({ image: p.url, buttons: [book(p.room)] })) });
    if (own.length === 1) return say(s, buttons(`*${own[0].room}*`, [[`w_${own[0].room}`, "Book this room"], ["rooms", "All rooms"], ["menu", "Main menu"]], { image: own[0].url }));
  }
  if (names.length < 2) return ratesInfo(s, deps);
  const q = await tomorrowsRooms(deps);
  const more = names.every((n) => all.filter((p) => p.room === n).length >= 2);
  const cards = names.slice(0, 10).map((name) => {
    const r = q.ok ? q.rooms.find((x) => sameRoom(x.name, name)) : undefined;
    return { image: all.find((p) => p.room === name)!.url, body: `*${name}*${r ? `\n${perNight(r)}` : ""}`, buttons: [book(name), ...(more ? [{ id: `p_${name}`, title: "More photos" }] : [])] };
  });
  return say(s, { type: "cards", body: `*Our rooms*\n\nPrices can change with your dates and offers. ${cardsHint(s.data)}`, cards });
}

// ── The booking request ─────────────────────────────────────────────────────────────────────────────────────────────

const shortDay = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

/** Everything in one go: the form, or one message in the guest's own words. */
function askDetails(s: BotSession, deps: BotDeps, change = false): BotOutput {
  const d = s.data;
  const { form } = deps.config;
  const example = change ? "3 adults" : `${shortDay(addDays(todayKarachi(deps.now()), 3))}, 2 nights, 2 adults, Ali Khan`;
  const title = change ? "*Change your details*" : `*Book ${d.wantRoom ? `the ${d.wantRoom}` : "a room"}*`;
  const typed = change
    ? `Write what you want to change, for example:\n${example}`
    : `Please write your details in one message:\n• Check-in date and nights\n• Number of guests\n• Your name\n• Email (optional)\n\nFor example:\n${example}`;
  const tap = `Tap the button and fill in your dates, guests and name.\n\nOr ${change ? "just write what to change" : "write it here in one message"}, for example:\n${example}`;
  const next: BotSession = { ...s, data: { ...d, sent: undefined } };
  if (form) return say(next, { type: "form", body: `${title}\n\n${tap}`, plain: `${title}\n\n${typed}`, button: change ? "Open the form" : "Fill in the form", form, data: formData(d, deps.now()), footer: MENU_HINT }, "ask_details");
  return say(next, buttons(`${title}\n\n${typed}`, [["menu", "Main menu"], ["staff", "Talk to staff"]]), "ask_details");
}

const askCheckin = (s: BotSession, deps: BotDeps): BotOutput => {
  const today = todayKarachi(deps.now());
  return say(s, buttons("*Check-in date*\n\nWhich day will you arrive? Tap below or write a date, like 25 Dec.", [[`d_${today}`, "Today"], [`d_${addDays(today, 1)}`, "Tomorrow"], ["menu", "Main menu"]]), "ask_checkin");
};

const askNights = (s: BotSession): BotOutput =>
  say(s, buttons(`*${s.data.checkIn ? `Check-in ${day(s.data.checkIn)}` : "Your stay"}*\n\nHow many nights will you stay?`, [["n_1", "1 night"], ["n_2", "2 nights"], ["n_3", "3 nights"]], { footer: "For a longer stay, write the number of nights." }), "ask_nights");

const askGuests = (s: BotSession): BotOutput =>
  say(s, buttons("*Guests*\n\nHow many people will stay?\n\nWith children or more guests, please write it, like 3 adults 2 children.", [["g_1_0", "1 adult"], ["g_2_0", "2 adults"], ["g_3_0", "3 adults"]], { footer: MENU_HINT }), "ask_guests");

// The chat's saved name is never offered: it can be the hotel's own phone book entry for this person.
const askName = (s: BotSession): BotOutput => say(s, buttons(`*${s.data.roomName}*\n\nWhat name should the booking be in? Please write the guest's full name.`, [["change", "Change details"], ["menu", "Main menu"]]), "ask_name");

/** The guest changed something: a price and a room chosen for the old details no longer count, but the room is still wanted. */
function withDetails(d: BookingData, next: Partial<BookingData>): BookingData {
  const stay = (["checkIn", "nights", "adults", "children"] as const).some((k) => next[k] !== undefined && next[k] !== d[k]);
  const merged = { ...d, ...next, sent: undefined };
  if (!stay && !next.wantRoom) return merged;
  return { ...merged, wantRoom: next.wantRoom ?? d.roomName ?? d.wantRoom, rooms: undefined, roomId: undefined, roomName: undefined, total: undefined, preTax: undefined, requiresAdvance: undefined };
}

/** The next thing that is still missing. */
async function proceed(s: BotSession, deps: BotDeps): Promise<BotOutput> {
  const d = s.data;
  if (!d.checkIn && !d.nights && !d.adults) return askDetails(s, deps);
  if (!d.checkIn) return askCheckin(s, deps);
  if (!d.nights) return askNights(s);
  if (!d.adults) return askGuests(s);
  if (!d.roomId) return chooseRoom(s, deps);
  if (!d.guestName) return askName(s);
  return check(s);
}

const withRoom = (d: BookingData, r: RoomOption): BookingData => ({ ...d, roomId: r.roomId, roomName: r.name, total: r.total, preTax: r.preTax, requiresAdvance: r.requiresAdvance, wantRoom: undefined });

async function chooseRoom(s: BotSession, deps: BotDeps): Promise<BotOutput> {
  const d = s.data;
  const checkOut = addDays(d.checkIn!, d.nights!);
  const q = await deps.api.quote({ checkIn: d.checkIn!, checkOut, adults: d.adults!, children: d.children ?? 0 });
  if (!q.ok) return toStaff(s, "Guest wants to book, but the bot could not load the rooms.");
  const open = q.rooms.filter((r) => r.available).sort((a, b) => a.total - b.total).slice(0, 8);
  // Not sold out, but no single room fits the group (a family that needs two rooms): that is a guest for staff.
  if (!open.length && q.rooms.some((r) => /^sleeps/i.test(r.reason ?? ""))) return toStaff(s, "Guest wants to book, but no single room fits the whole group. They may need more than one room.", "Your group needs more than one room. Our team will arrange this with you here shortly.");
  const stay = `${day(d.checkIn!)} to ${day(checkOut)}\n${nightsWord(d.nights!)}, ${guestsWord(d)}`;
  if (!open.length) return say(s, buttons(`*No free room*\n\nSorry, we are full for these dates:\n${stay}\n\nWould you like other dates?`, [["dates", "Other dates"], ["staff", "Talk to staff"], ["menu", "Main menu"]]), "ask_checkin");

  const rooms: RoomOption[] = open.map(({ roomId, name, total, perNight: each, nights, refundable, requiresAdvance, preTax }) => ({ roomId, name, total, perNight: each, nights, refundable, requiresAdvance, preTax }));
  const wanted = d.wantRoom ? rooms.find((r) => sameRoom(r.name, d.wantRoom!)) : undefined;
  if (wanted) return proceed({ ...s, data: withRoom({ ...d, rooms }, wanted) }, deps);
  const next = { ...s, data: { ...d, rooms, wantRoom: undefined } };
  // The hotel has the room, but its rate or guest limit is not confirmed in the knowledge base.
  if (d.wantRoom && !q.rooms.some((r) => sameRoom(r.name, d.wantRoom!))) return toStaff(next, `Guest wants the ${d.wantRoom}. The bot has no confirmed price for it.`, `Our team will send you the price of the ${d.wantRoom} here shortly.`);
  const head = `*Choose your room*\n\n${stay}${d.wantRoom ? `\n\nThe ${d.wantRoom} does not fit these dates or this many guests. These rooms do:` : ""}`;
  const price = (r: RoomOption) => {
    const t = taxOf(r);
    return t ? `${rs(r.preTax!)} + ${rs(t.tax)} tax = ${rs(r.total)}` : `${rs(r.total)} total, taxes included`;
  };
  const change = "Our team confirms that the room is free before it is booked. Write “change” to change your dates or guests.";
  const pictures = rooms.map((r) => (deps.config.photos ?? []).find((p) => sameRoom(p.room, r.name))?.url);
  if (rooms.length >= 2 && pictures.every((url) => url !== undefined)) {
    return say(next, { type: "cards", body: `${head}\n\n${change}`, cards: rooms.map((r, i) => ({ image: pictures[i]!, body: `*${r.name}*\n${price(r)}`, buttons: [{ id: `r_${i}`, title: "Choose this room" }] })) }, "pick_room");
  }
  const lines = rooms.map((r, i) => `${i + 1}. *${r.name}*\n${price(r)}`).join("\n\n");
  return say(next, buttons(`${head}\n\n${lines}\n\n${rooms.length > 3 ? "Tap a room, or write its number. " : ""}${change}`, rooms.slice(0, 3).map((r, i) => [`r_${i}`, r.name])), "pick_room");
}

function check(s: BotSession): BotOutput {
  const lines = requestLines(s.data).join("\n") + (s.data.requiresAdvance ? "\nThis price is paid in full in advance." : "");
  return say(s, buttons(`*Please check your request*\n\n${lines}`, [["send", "Send request"], ["change", "Change details"], ["menu", "Main menu"]], { footer: "Not booked yet: our team confirms it here." }), "confirm");
}

function send(s: BotSession): BotOutput {
  const d = s.data;
  return {
    session: { ...s, step: "handoff", data: { ...d, sent: true }, strikes: 0 },
    messages: [buttons(`*Request sent*\n\nThank you, ${d.guestName}. Our booking team has your request:\n\n${requestLines(d).join("\n")}\n\nThey will reply here to confirm the room and complete your booking. Your room is not booked yet. If anything is wrong, just write it here.`, [["rooms", "Rooms & photos"], ["rates", "Hotel info"], ["menu", "Main menu"]])],
    handoff: true,
    staffAlert: `New booking request: ${d.guestName}${d.requiresAdvance ? "\nThis room's offer is paid in full in advance." : ""}\nPlease check that the room is free: the bot does not check it. The guest was told the price below, from our knowledge base. The website may show another.${d.extra || d.existing?.length ? "\nThe guest already has a booking and wants another room." : ""}`,
    tags: { add: TAG_QUALIFIED, remove: TAG_NOT_GUEST },
  };
}

const alreadySent = (s: BotSession): BotOutput => say(s, buttons("Our booking team already has your request and will reply here. To change something in it, just write it here.", [["new", "New booking"], ["rates", "Hotel info"], ["menu", "Main menu"]]));

/** A booking from the start. Who the guest is stays known; so does that they already have a booking. */
const fresh = (s: BotSession): BotSession => ({ step: "menu", data: { guestName: s.data.guestName, guestEmail: s.data.guestEmail, extra: s.data.extra || !!s.data.existing?.length || undefined, existing: s.data.existing }, strikes: 0 });

/** A date that has just passed: next year is only a guess, so ask. */
const askWhichYear = (s: BotSession, p: NonNullable<Details["passed"]>): BotOutput =>
  say(s, buttons(`*${day(p.date)} has already passed*\n\nDid you mean ${day(p.nextYear)}?`, [[`d_${p.nextYear}`, clip(`Yes, ${shortDay(p.nextYear)} ${p.nextYear.slice(0, 4)}`, 20)], ["dates", "Another date"], ["menu", "Main menu"]]), "ask_checkin");

async function applyDetails(s: BotSession, details: Details, deps: BotDeps): Promise<BotOutput> {
  const { passed, ...known } = details;
  const next = { ...s, data: withDetails(s.data, known) };
  return passed ? askWhichYear(next, passed) : proceed(next, deps);
}

// ── What a tap or a message leads to ────────────────────────────────────────────────────────────────────────────────

/** The guest's words in the alert, on one line, so that they can't look like lines of the alert itself. */
const quoted = (said: string) => clip(said.replace(/\s+/g, " "), 200);

/** Cancelling or changing a booking that exists is for staff. */
const changeBooking = (s: BotSession, said: string): BotOutput =>
  toStaff(s, `${s.data.existing?.length ? `The guest wants to change or cancel booking ${s.data.existing.map((b) => b.bookingRef).join(", ")}.` : "The guest wants to change or cancel a booking. No upcoming booking was found for this number."} They wrote: "${quoted(said)}"`);

async function start(input: BotInput, deps: BotDeps): Promise<BotOutput> {
  const s = newSession();
  const said = input.kind === "text" ? (input.text ?? "").trim() : "";
  const found = await deps.api.lookup(input.phone, findBookingRef(said) ?? undefined);
  const list = found.ok ? found.bookings : [];
  if (list.length) {
    // A guest in the hotel right now needs a person, not a menu.
    const inHouse = list.find((b) => b.matchedBy === "phone" && b.status === "checked_in");
    if (inHouse) return toStaff(s, `A guest staying now needs help (booking ${inHouse.bookingRef}).`);
    const own = list.some((b) => b.matchedBy === "phone");
    if (wantsChange(said) || wantsCancel(said)) return changeBooking({ ...s, data: { existing: list } }, said);
    return say({ ...s, data: { existing: list } }, buttons(`Hello! I can see your booking:\n${describeExisting(list)}\n\nWhat would you like to do?`, [["extra", own ? "Book another room" : "New booking"], ["staff", "Talk to staff"], ["menu", "Main menu"]]), "existing");
  }
  if (!said || MENU_WORDS.test(said)) return say(s, greeting(deps));
  if (wantsChange(said)) return changeBooking(s, said);
  return (await understand(s, said, deps)) ?? say(s, greeting(deps));
}

/** What a typed message asks for, whatever the step. Null when it says nothing the bot knows. */
async function understand(s: BotSession, said: string, deps: BotDeps): Promise<BotOutput | null> {
  const room = roomNamed(said, roomNames(s, deps));
  if (PHOTO_WORDS.test(said)) return photos(s, deps, room);
  const asked: Asked = s.step === "ask_nights" ? "nights" : s.step === "ask_guests" ? "guests" : null;
  const details: Details & { wantRoom?: string } = readDetails(said, deps.now(), asked, s.data);
  // "the king room please": only a wish while booking or together with a date, else it may be a question about that room.
  const question = /\?|\b(what|difference|size|how|kya|kaisa|kitn\w*)\b/i.test(said) || RATE_WORDS.test(said);
  if (room && ((BOOKING_STEPS.includes(s.step) && !question) || WANTS_ROOM.test(said) || details.checkIn)) details.wantRoom = room;
  const idle = !BOOKING_STEPS.includes(s.step);
  if (Object.keys(details).length && (!idle || details.checkIn || details.passed || details.wantRoom || details.nights)) return applyDetails(s, details, deps);
  const topic = topicAsked(said, deps.config.info);
  // "tax kitna hai" is about the tax, "king room kitne ka hai" about the rates.
  if (RATE_WORDS.test(said) && !/\bbook/i.test(said) && (topic < 0 || /\b(rates?|prices?|rent|tariff|kiraya)\b/i.test(said))) return ratesInfo(s, deps);
  if (idle && WANTS_ROOM.test(said) && BOOK_WORDS.test(said)) return askDetails(s, deps);
  if (topic >= 0) return answer(s, deps, topic);
  if (room && question) return photos(s, deps);
  if (idle && BOOK_WORDS.test(said)) return askDetails(s, deps);
  return null;
}

/** A tap on any button or list row, from this message or an older one. Null when the id is not ours. */
async function tapped(s: BotSession, id: string, deps: BotDeps): Promise<BotOutput | null> {
  const d = s.data;
  const [, kind, arg] = id.match(/^([a-z])_(.+)$/) ?? [];
  switch (id) {
    case "menu": return mainMenu(s);
    case "rates": return infoList(s, deps);
    case "info_rooms": return ratesInfo(s, deps);
    case "rooms": return photos(s, deps);
    case "book": return d.sent ? alreadySent(s) : askDetails(s.step === "existing" ? fresh(s) : s, deps);
    case "new": case "extra": return askDetails(fresh(s), deps);
    case "resume": return d.sent ? alreadySent(s) : proceed(s, deps);
    case "dates": return askCheckin(s, deps);
    case "change": return d.sent ? alreadySent(s) : askDetails({ ...s, data: { ...d, wantRoom: d.roomName ?? d.wantRoom } }, deps, true);
    case "send": case "confirm": return d.sent ? alreadySent(s) : d.roomId && d.guestName ? send(s) : proceed(s, deps);
  }
  if (kind === "i") return deps.config.info[Number(arg)] ? answer(s, deps, Number(arg)) : infoList(s, deps);
  if (kind === "p") return photos(s, deps, arg);
  if (!kind || !"wdngr".includes(kind)) return null;
  if (d.sent) return alreadySent(s);
  if (kind === "w") return proceed({ ...s, data: withDetails(d, { wantRoom: arg }) }, deps);
  if (kind === "d") return arg >= todayKarachi(deps.now()) ? applyDetails(s, { checkIn: arg }, deps) : askCheckin(s, deps); // "Today" on a message from yesterday
  if (kind === "n") return applyDetails(s, { nights: Number(arg) }, deps);
  if (kind === "g") return applyDetails(s, parseGuests({ id }) ?? {}, deps);
  const room = d.rooms?.[Number(arg)];
  return room ? proceed({ ...s, data: withRoom(d, room) }, deps) : proceed(s, deps);
}

/** The question of this step once more, after an answer the bot couldn't use. */
async function askAgain(s: BotSession, deps: BotDeps, typed: boolean): Promise<BotOutput> {
  const again = strike(s, false);
  if (again.strikes >= 3) return toStaff(again, "The bot could not understand this guest.");
  const out = s.step === "existing"
    ? say(s, buttons(`${describeExisting(s.data.existing ?? [])}\n\nPlease choose an option.`, [["extra", "Book another room"], ["staff", "Talk to staff"], ["menu", "Main menu"]]))
    : !BOOKING_STEPS.includes(s.step)
      ? again.strikes === 1 && typed ? say(s, buttons("Sorry, I don't have an answer to that. Our staff can help you, or look at the hotel info.", [["staff", "Talk to staff"], ["rates", "Hotel info"], ["menu", "Main menu"]])) : mainMenu(s)
      : s.step === "ask_details" ? askDetails(s, deps) : s.step === "ask_checkin" ? askCheckin(s, deps) : await proceed(s, deps);
  const [first] = out.messages; // always a question or a menu, never the pin
  const sorry = out.handoff ? "" : !typed ? "Sorry, I can't open voice messages, photos or files. Please write your message, or write “staff” to talk to a person.\n\n" : BOOKING_STEPS.includes(s.step) ? "Sorry, I did not understand that.\n\n" : "";
  return { ...out, session: { ...out.session, strikes: out.handoff ? 0 : again.strikes }, messages: [{ ...first, body: `${sorry}${first.body}` }] };
}

/** Buttons that book, as opposed to ones that only show something. */
const BOOKING_TAP = /^(book|new|resume|change|send|dates)$|^[wdngr]_/;

async function route(session: BotSession | null, input: BotInput, deps: BotDeps): Promise<BotOutput> {
  const s = session ?? newSession();
  const typed = input.kind === "text";
  const said = typed ? (input.text ?? "").trim() : "";
  const waiting = s.step === "handoff";
  // "room for 2 staff members, 25 dec" is a booking, not a call for staff.
  const wantsStaff = input.id === "staff" || (typed && STAFF_WORDS.test(said.replace(/\S+@\S+/g, "")) && (/\b(talk|speak|call|baat)\b/i.test(said) || !readDetails(said, deps.now()).checkIn));

  // A booking that waits for its payment receipt was made while the bot booked by itself: a person finishes it.
  if (s.step === "await_receipt") return toStaff({ ...s, data: {} }, `The guest of booking ${s.data.bookingRef} wrote. That booking waits for its payment receipt.`);

  // A button or form from before the chat was forgotten (24 hours): the guest may have booked in the meantime.
  let known: ActiveBooking[] | undefined;
  if (!session && (input.kind === "form" || BOOKING_TAP.test(input.id ?? ""))) {
    const found = await deps.api.lookup(input.phone);
    known = found.ok && found.bookings.length ? found.bookings : undefined;
    if (known && (input.kind !== "form" || known.some((b) => b.status === "checked_in"))) return start({ ...input, kind: "other" }, deps);
  }

  if (input.kind === "form") {
    const answers = readForm(input.form, deps.now());
    if (known) s.data = { ...s.data, existing: known };
    return answers ? applyDetails(waiting ? fresh(s) : s, answers, deps) : askCheckin(waiting ? fresh(s) : s, deps);
  }

  if (typed && !waiting && !BOOKING_STEPS.includes(s.step)) {
    // Before "talk to staff": a vendor asking for the manager is still a vendor.
    if (soundsLikeNotGuest(said)) {
      if (s.data.notGuest) return { session: s, messages: [] };
      return {
        session: { step: "menu", data: { notGuest: true }, strikes: 0 },
        messages: [buttons("Thank you for your message. This chat is for room bookings. The hotel has your message and will contact you if needed.", [["book", "Book a room"]])],
        tags: { add: TAG_NOT_GUEST },
      };
    }
    // Still the same job seeker or vendor: stay quiet unless they now ask for something a guest would.
    if (s.data.notGuest && !wantsStaff && !BOOK_WORDS.test(said) && !RATE_WORDS.test(said) && !MENU_WORDS.test(said)) return { session: s, messages: [] };
  }

  if (typed && !waiting) {
    if (wantsMany(said)) {
      const { checkIn, nights, adults, children } = readDetails(said, deps.now(), null, s.data);
      const told = Object.fromEntries(Object.entries({ checkIn, nights, adults, children }).filter(([, v]) => v !== undefined));
      return toStaff({ ...s, data: withDetails(s.data, told) }, `The guest wants more than one room, or is a large group: "${quoted(said)}"`, "Our team will arrange this with you here shortly.");
    }
    // With a booking on file and a new request begun, only "cancel" is surely about the booking: "change my dates" can be the request.
    if (s.data.existing?.length && s.step !== "done" && wantsCancel(said)) return changeBooking(s, said);
    if (wantsChange(said) && !started(s.data)) return session && s.step !== "done" ? changeBooking(s, said) : start(input, deps);
    const why = forStaff(said);
    // With a date in it, it is a booking first: staff get it at the end, with these words (see requestStep).
    if (why && !readDetails(said, deps.now(), null, s.data).checkIn) return toStaff(s, `${why} They wrote: "${quoted(said)}"`);
  }
  if (wantsStaff && !waiting) return toStaff(s, "Guest asked to talk to staff.");
  if (wantsStaff) return say(s, text("Our team has your message and will reply here shortly."));

  if (input.id) return (await tapped(s, input.id, deps)) ?? (started(s.data) && !waiting ? proceed(s, deps) : mainMenu(s));

  if (waiting) {
    // Staff have this chat now. Questions about the hotel are still answered; anything else is for them to read.
    if (typed && MENU_WORDS.test(said)) return mainMenu(s);
    if (typed && PHOTO_WORDS.test(said)) return photos(s, deps, roomNamed(said, roomNames(s, deps)));
    // Handed over before anything was sent (a question for staff), and now the guest gives a date: go on with the booking.
    if (typed && !s.data.sent && !wantsMany(said)) {
      const { passed, ...known } = readDetails(said, deps.now(), null, s.data);
      if (known.checkIn || passed) return applyDetails(s, { ...known, ...(passed ? { passed } : {}) }, deps);
    }
    const asks = typed && (/\?|\b(what|where|when|how|is|are|can|do|kya|kahan|kab|kitn\w*|hoga|hogi|milega|milta)\b/i.test(said) || /^(\S+\s+){1,4}hai\W*$/i.test(said) && !/\b(di|diya|dia|gaya|gya|kar|kr) hai/i.test(said));
    if (typed && RATE_WORDS.test(said) && !forStaff(said) && /\?|^(what|how|kya|kitn\w*|rates?|prices?)\b/i.test(said)) { // not "the price is too high"
      const out = await ratesInfo(s, deps);
      return out.handoff ? { session: s, messages: [] } : out; // staff have the chat already: no second alert
    }
    const topic = asks ? topicAsked(said, deps.config.info) : -1;
    return topic >= 0 ? answer(s, deps, topic) : { session: s, messages: [] };
  }

  if (!session || s.step === "done") return start(input, deps);
  if (typed && MENU_WORDS.test(said)) return started(s.data) || /^menu/i.test(said) ? mainMenu(s) : start(input, deps);
  if (typed && s.step === "confirm" && YES.test(said)) return send(s);
  if (typed && s.step === "ask_name" && ![CONTINUE, NEW, CHANGE].some((w) => w.test(said)) && topicAsked(said, deps.config.info) < 0 && !PHOTO_WORDS.test(said)) {
    const { guestName } = readDetails(said, deps.now(), "name");
    if (guestName) return applyDetails(s, { guestName }, deps);
  }
  if (typed && CONTINUE.test(said) && started(s.data)) return proceed(s, deps);
  if (typed && NEW.test(said) && started(s.data)) return applyDetails(fresh(s), readDetails(said, deps.now()), deps);
  if (typed && s.step === "pick_room" && /^\d$/.test(said) && s.data.rooms?.[Number(said) - 1]) return proceed({ ...s, data: withRoom(s.data, s.data.rooms[Number(said) - 1]) }, deps);
  if (typed && started(s.data) && wantsCancel(said)) {
    return say(s, buttons("Nothing has been booked or sent yet, so there is nothing to cancel.", [["resume", "Continue booking"], ["staff", "Talk to staff"], ["menu", "Main menu"]]));
  }
  if (typed && THANKS.test(said) && s.step !== "confirm") return say(s, buttons("Is there anything else we can help you with?", wayOn(s.data)));
  const out = typed ? await understand(s, said, deps) : null;
  if (out) return out;
  if (typed && ((s.step === "confirm" && NO.test(said)) || (started(s.data) && CHANGE.test(said)))) return askDetails({ ...s, data: { ...s.data, wantRoom: s.data.roomName ?? s.data.wantRoom } }, deps, true);
  return askAgain(s, deps, typed);
}

export async function requestStep(session: BotSession | null, input: BotInput, deps: BotDeps): Promise<BotOutput> {
  const { infoOpen, ...data } = session?.data ?? {};
  const topic = infoOpen && input.kind === "text" ? infoNumber((input.text ?? "").trim(), deps) : null;
  const out = await route(session && { ...session, data }, topic ? { ...input, kind: "button", id: topic } : input, deps);
  if (topic) out.session.data.infoOpen = true; // the list is still there to choose from again
  // A guest already waiting for staff who goes on with the bot is still waiting: the alert is repeated until a person writes.
  const alert = out.session.data.alert ?? session?.data.alert;
  const kept = alert ? { ...out, session: { ...out.session, data: { ...out.session.data, alert } } } : out;
  const said = input.kind === "text" ? (input.text ?? "").trim() : "";
  const why = forStaff(said);
  // "25 dec, 2 nights, last price?": the booking goes on, and staff read the question together with the request.
  if (why && !kept.handoff && BOOKING_STEPS.includes(kept.session.step) && readDetails(said, deps.now()).checkIn) {
    const note = clip([kept.session.data.note, `${why} They wrote: "${quoted(said)}"`].filter(Boolean).join("\n"), 600);
    return { ...kept, session: { ...kept.session, data: { ...kept.session.data, note } } };
  }
  if (!kept.staffAlert) return kept;
  // Staff book from the alert, so it carries the guest's number and every answer so far.
  return { ...kept, staffAlert: [kept.staffAlert, ...(kept.session.data.note ? [kept.session.data.note] : []), ...requestLines(kept.session.data), `WhatsApp: +${input.phone.replace(/\D/g, "")}`].join("\n") };
}
