// What both sides of the booking bot share: the shapes of a message, a conversation and a hotel, and small helpers.
// engine.ts is the bot that books by itself, request.ts the one that collects a request for staff.

import { addDays } from "./parse";
import type { BookingForm } from "./form";
import type { MapPin } from "../../socially-snap/client";

export type BotMessage =
  | { type: "text"; body: string }
  /** A pin on the map. `body` is the same as a link, for the inbox and for when a pin can't be sent. */
  | { type: "location"; pin: MapPin; body: string }
  /** `image`: a photo above the text. `footer`: a hint in small print, so it never needs a message of its own. */
  | { type: "buttons"; body: string; buttons: { id: string; title: string }[]; image?: string; footer?: string }
  /** `more`: choices that are not the answer itself (change the details, main menu), under their own heading. */
  | { type: "list"; body: string; button: string; rows: ListRow[]; more?: ListRow[]; footer?: string }
  /** Photos side by side, each with the same number of buttons (WhatsApp needs 2 to 10 cards, and a button on every one; the text is optional). */
  | { type: "cards"; body: string; cards: { image: string; body?: string; buttons: { id: string; title: string }[] }[] }
  /** The booking form (see form.ts). */
  | { type: "form"; body: string; /** The same question for a guest who can't be shown a form. */ plain: string; button: string; form: BookingForm; data: Record<string, string>; footer?: string };

export type ListRow = { id: string; title: string; description?: string };

export type Step = "existing" | "menu" | "info" | "ask_details" | "ask_checkin" | "ask_nights" | "ask_guests" | "pick_room" | "ask_name" | "confirm" | "await_receipt" | "done" | "handoff";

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
  /** What staff must read with the request: the guest asked it in the same message as the dates. */
  note?: string;
  guestEmail?: string;
  /** The room the guest asked for before the free rooms were known. */
  wantRoom?: string;
  /** The numbered hotel info was the last thing sent: a bare number is a topic, not nights or guests. */
  infoOpen?: boolean;
  /** The request has gone to staff. */
  sent?: boolean;
  /** This person was told the chat is for bookings (a job seeker, a vendor): the bot doesn't keep answering them. */
  notGuest?: boolean;
  /** The alert staff got when the chat was handed to them; repeated until a person answers (see alertAction). */
  alert?: { at: string; text: string; tries: number };
};

export type BotSession = { step: Step; data: BookingData; strikes: number; holdUntil?: string | null };
export const newSession = (): BotSession => ({ step: "menu", data: {}, strikes: 0 });

export type ApiFail = { ok: false; error: string; existing?: ActiveBooking[] };
export type HotelApi = {
  /** The same as quote, but it may be a few minutes old: only for showing prices, never for a booking. */
  showRates?: HotelApi["quote"];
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

/** A photo from the hotel's knowledge base. `room` is the room's name on the hotel's website. */
export type RoomPhoto = { room: string; url: string };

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
  /** Real photos of the rooms, and one of the hotel for the greeting. */
  photos?: RoomPhoto[];
  hotelPhoto?: string;
  /** Where the hotel is, sent with the answer about its location. */
  pin?: MapPin;
  /** The booking form on this number's WhatsApp account. Not set: the guest writes the details. */
  form?: BookingForm;
};

export type BotInput = {
  kind: "text" | "button" | "list" | "form" | "media" | "other";
  /** The raw answers of a filled-in booking form. */
  form?: unknown;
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

export const rs = (n: number) => `Rs ${Math.round(n).toLocaleString("en-US")}`;
export const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
export const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);
export const text = (body: string): BotMessage => ({ type: "text", body });
export const buttons = (body: string, b: [string, string][], extra: { image?: string; footer?: string } = {}): BotMessage => ({ type: "buttons", body, buttons: b.map(([id, title]) => ({ id, title: clip(title, 20) })), ...extra });

/** Everyday words for what a topic is called. */
const TOPIC_WORDS: Record<string, string> = { address: "location", kahan: "location", where: "location", map: "location", directions: "location", nashta: "breakfast", discount: "offers", discounts: "offers", deal: "offers", deals: "offers", kids: "children", child: "children", bache: "children", bachay: "children", bachon: "children", bacha: "children", bachy: "children", car: "parking", gari: "parking", gaari: "parking", pickup: "shuttle", pick: "shuttle", khana: "breakfast", advance: "payment", smoke: "smoking", pet: "pets", internet: "wifi", refundable: "refund", cancellation: "cancel" };
/** Things guests ask about that are inside an answer rather than in its title. */
const IN_ANSWER = new Set(["wifi", "parking", "breakfast", "smoking", "pets", "shuttle", "address"]);
/** In many titles or questions, so they say nothing about the topic. */
const VAGUE = new Set(["hotel", "room", "rooms", "and", "the", "out", "extra", "contact"]);

/** The topic a typed question is about: a word of its title ("location", "tax"), or a facility its answer names ("wifi"). -1 when none. */
export function topicAsked(said: string, info: InfoTopic[]): number {
  if (/\bavailab/i.test(said)) return -1; // a guest asking for a room, whatever else is in the message
  const words = said.toLowerCase().replace(/wi-fi/g, "wifi").split(/[^a-z]+/).filter(Boolean).flatMap((w) => (TOPIC_WORDS[w] ? [w, TOPIC_WORDS[w]] : [w]));
  const inTitle = info.findIndex((tp) => tp.title.toLowerCase().split(/[^a-z]+/).some((w) => w.length > 2 && !VAGUE.has(w) && words.some((x) => x === w || x === `${w}s` || `${x}s` === w)));
  return inTitle >= 0 ? inTitle : info.findIndex((tp) => words.some((w) => IN_ANSWER.has(w) && tp.body.toLowerCase().replace(/wi-fi/g, "wifi").includes(w)));
}

export const STAFF_WORDS = /\b(staff|human|agent|reception|manager|call me|(talk|speak) (to|with) (someone|a person|somebody)|baat kar\w*|insaan)\b/i;
export const MENU_WORDS = /^(menu|start|restart|hi|hello|hey|salam|salaam|assalam[a-z ]*|aoa|a\.?o\.?a|hlo|helo)\W*$/i;
export const BOOK_WORDS = /\b(book|booking|reserve|reservation|room|kamra|kamre|rooms)\b/i;

export const RATE_WORDS = /\b(rates?|prices?|rent|tariff|kitna|kitne|kiraya|cheap|cheapest|affordable|sast[aei])\b/i;
/** Someone looking for work or selling something. Only trusted when nothing else in the message sounds like a guest. */
export const NOT_GUEST_WORDS = /\b(jobs?|vacanc(y|ies)|hiring|cv|resume|internship|naukri|mulazmat|suppliers?|vendors?|wholesale|seo|digital marketing|social media marketing|software house|sponsorship)\b/i;
export const GUEST_WORDS = /\b(stay|staying|nights?|raat|rehna|guests?|check.?in|available|availability|family)\b/i;
export const soundsLikeNotGuest = (t: string) => NOT_GUEST_WORDS.test(t) && !BOOK_WORDS.test(t) && !RATE_WORDS.test(t) && !GUEST_WORDS.test(t);

export const TAG_QUALIFIED = "qualified";
export const TAG_NOT_GUEST = "not a guest";

/** The tax on a stay, as the website shows it: price before tax, the tax, the total. Null when the hotel sent no pre-tax price. */
export const taxOf = (r: { preTax?: number; total: number }) => (r.preTax && r.total > r.preTax ? { tax: Math.round(r.total - r.preTax), pct: Math.round(((r.total - r.preTax) / r.preTax) * 100) } : null);

export const statusWord = (s: string) => ({ pending: "waiting for confirmation", confirmed: "confirmed", checked_in: "checked in" })[s] ?? s;

export function describeExisting(list: ActiveBooking[]): string {
  return list
    .map((b) =>
      b.matchedBy === "ref"
        ? `Booking ${b.bookingRef}: ${day(b.checkIn)} to ${day(b.checkOut)}, ${statusWord(b.status)}.`
        : `Booking ${b.bookingRef}${b.roomName ? ` (${b.roomName})` : ""}: ${day(b.checkIn)} to ${day(b.checkOut)}, ${b.nights} night${b.nights > 1 ? "s" : ""}, ${rs(b.grandTotal)}. Status: ${statusWord(b.status)}${b.status === "pending" ? (b.hasReceipt ? " (we have your receipt)" : "") : ""}.`
    )
    .join("\n");
}

export const strike = (s: BotSession, ok: boolean): BotSession => ({ ...s, strikes: ok ? 0 : s.strikes + 1 });
export const handoffOutput = (s: BotSession, why: string): BotOutput => ({
  session: { ...s, step: "handoff", strikes: 0 },
  messages: [text("Our team will reply to you here shortly. Thank you for your patience.")],
  handoff: true,
  staffAlert: why,
});

export const guestsWord = (d: BookingData) => `${d.adults} adult${d.adults! > 1 ? "s" : ""}${d.children ? `, ${d.children} child${d.children > 1 ? "ren" : ""}` : ""}`;

/** Everything the guest has told us so far, one line each: for the guest to check and for staff to book from. */
export function requestLines(d: BookingData): string[] {
  const lines: string[] = [];
  if (d.guestName) lines.push(`Name: ${d.guestName}`);
  if (d.checkIn) lines.push(d.nights ? `Dates: ${day(d.checkIn)} to ${day(addDays(d.checkIn, d.nights))} (${d.nights} night${d.nights > 1 ? "s" : ""})` : `Check-in: ${day(d.checkIn)}`);
  if (d.adults) lines.push(`Guests: ${guestsWord(d)}`);
  if (d.roomName) lines.push(`Room: ${d.roomName}`);
  if (d.total) lines.push(`Total: ${rs(d.total)}, taxes included`);
  if (d.guestEmail) lines.push(`Email: ${d.guestEmail}`);
  return lines;
}
