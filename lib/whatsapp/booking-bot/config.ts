// A number's booking-bot settings (wa_accounts.booking_bot). The bot runs only when every needed setting is present and sane,
// so a half-filled form can never make it tell guests something empty or wrong.

import type { MapPin } from "../../socially-snap/client";
import type { BotConfig, InfoTopic, RoomPhoto } from "./engine";
import { parseEmail } from "./parse";

export type StoredBotSettings = {
  enabled?: boolean;
  hotelName?: string;
  /** "staff": the bot collects the details and staff book. Anything else: the bot books. */
  bookingMode?: string;
  alertEmail?: string;
  /** "all": every guest is answered. "test": only testNumbers are. Staff mode counts as "test" until "all" is chosen. */
  audience?: string;
  testNumbers?: string;
  advanceMode?: string;
  advanceValue?: number | string;
  holdMinutes?: number | string;
  paymentText?: string;
  refundNote?: string;
  info?: unknown;
};

export type ParsedBotSettings = { ok: true; config: BotConfig } | { ok: false; problem: string };

export const MAX_INFO_TOPICS = 9;
export const MAX_TEST_NUMBERS = 20;

/** The phone numbers of a test, one per line or separated by commas, as WhatsApp ids (0300 1234567 becomes 923001234567). Null when one is not a phone number. */
export function parseTestNumbers(raw: unknown): string[] | null {
  const out: string[] = [];
  for (const part of (typeof raw === "string" ? raw : "").split(/[\n,;]+/)) {
    if (!part.trim()) continue;
    if (/[^\d\s+().-]/.test(part)) return null;
    let d = part.replace(/\D/g, "").replace(/^00/, "");
    if (d.startsWith("0")) d = `92${d.slice(1)}`;
    else if (d.length === 10 && d.startsWith("3")) d = `92${d}`;
    if (d.length < 11 || d.length > 15) return null;
    if (!out.includes(d)) out.push(d);
  }
  return out;
}

/** Topics written by the hotel: a title (24 characters, it is a list row) and an answer (up to 900). Blank rows are dropped. */
export function cleanInfoTopics(raw: unknown): InfoTopic[] {
  if (!Array.isArray(raw)) return [];
  const out: InfoTopic[] = [];
  for (const t of raw) {
    if (!t || typeof t !== "object") continue;
    const title = typeof (t as InfoTopic).title === "string" ? (t as InfoTopic).title.trim().slice(0, 24) : "";
    const body = typeof (t as InfoTopic).body === "string" ? (t as InfoTopic).body.trim().slice(0, 900) : "";
    if (title && body) out.push({ title, body });
    if (out.length >= MAX_INFO_TOPICS) break;
  }
  return out;
}

/**
 * What a hotel's website lets the bot do. Elegant's booking API can also make a booking; the Silver Sand code base
 * (Silver Sand and Shiza Inn) only answers questions about rooms and existing bookings, so there staff must book.
 */
export function hotelCanRunBot(kind: string | null | undefined, staffBooks: boolean): boolean {
  return kind === "elegant" || (kind === "silver_sand" && staffBooks);
}

/** The knowledge base doc a staff-mode bot answers from (one per hotel, in that hotel's own project). */
export const KB_ANSWERS_DOC = { docType: "marketing_doc", slug: "guest-faq-bot" };

/** The rows of the table under one heading of that doc, without its header. Nothing when the doc is not approved (unless `draft`). */
function kbTable(content: string | null | undefined, heading: RegExp, opts: { draft?: boolean }): string[][] {
  const doc = content ?? "";
  // Only the first status line, above the first section, counts: a later note can't approve a draft.
  const status = doc.split(/^##\s+/m)[0].match(/^[\s*_]*status[\s*_]*:[\s*_]*([a-z]+)/im)?.[1];
  if (!opts.draft && status?.toLowerCase() !== "approved") return [];
  const section = doc.split(/^##\s+/m).find((part) => heading.test(part)) ?? "";
  return section
    .split("\n")
    .filter((line) => line.trim().startsWith("|"))
    .map((line) => line.trim().replace(/^\||\|$/g, "").split("|").map((cell) => cell.trim()))
    .slice(2); // the header and the line under it
}

/**
 * The hotel's photos, from the table "| Room | Photo |" under "Room photos" in the same doc. The room is named as on the
 * hotel's website; the row "Hotel" is the greeting's photo. WhatsApp fetches the link itself and takes only JPG and PNG.
 */
export function photosFromKb(content: string | null | undefined, opts: { draft?: boolean } = {}): { photos: RoomPhoto[]; hotelPhoto?: string } {
  const rows = kbTable(content, /^[^\n]*room photos/i, opts).filter(([room, url]) => room && room.length <= 100 && /^https:\/\/\S+\.(jpe?g|png)(\?\S*)?$/i.test(url ?? ""));
  const hotelPhoto = rows.find(([room]) => /^hotel$/i.test(room))?.[1];
  return { photos: rows.filter(([room]) => !/^hotel$/i.test(room)).map(([room, url]) => ({ room, url })), ...(hotelPhoto ? { hotelPhoto } : {}) };
}

/** The doc with the hotel's name, address and map pin: the only place these are kept. */
export const KB_NAP_DOC = { docType: "nap", slug: "main" };

/** The hotel's place on the map from that doc ("Map pin" or "Coordinates", as a table row or a list item). Undefined when a part is missing. */
export function pinFromNap(content: string | null | undefined): MapPin | undefined {
  const lines = (content ?? "").split("\n").map((line) => line.replace(/\*\*/g, "").trim());
  const value = (label: string) => {
    for (const line of lines) {
      const found = line.match(new RegExp(`^(?:\\|\\s*(?:${label})\\s*\\|\\s*([^|]+)|[-*]\\s*(?:${label})\\s*:\\s*(.+))`, "i"));
      if (found) return (found[1] ?? found[2]).trim();
    }
  };
  // Three decimals at least (about 100 m): a rounder number would send the guest to the wrong street.
  const [, latitude, longitude] = value("map pin|coordinates")?.match(/^(-?\d{1,2}\.\d{3,})\s*,\s*(-?\d{1,3}\.\d{3,})/) ?? [];
  const name = value("name");
  const address = value("address");
  if (!latitude || !name || !address || Math.abs(+latitude) > 90 || Math.abs(+longitude) > 180) return undefined;
  return { latitude: +latitude, longitude: +longitude, name, address };
}

/**
 * The bot's answers, read from the hotel's knowledge base doc so there is one place to change them. The doc says
 * "Status: APPROVED" and has a table "| Topic | English | ... |" under a heading with "Ready answers". A doc that is not
 * approved gives no answers at all. A row still carrying a [placeholder], a note about another doc or a "hand over" note
 * was written for us, not for guests, and is left out: staff answer that question.
 * With `draft` (a test, where only the test numbers are answered) a doc that is not approved yet is read too.
 */
export function topicsFromKb(content: string | null | undefined, opts: { draft?: boolean } = {}): InfoTopic[] {
  const rows = kbTable(content, /^[^\n]*ready answers/i, opts);
  return cleanInfoTopics(
    rows
      .filter(([title, body]) => title && body && !/[[\]`]|hand over|\b(?:doc|docs|knowledge base)\b|\b(?:see|refer to|from) [^.]*\bdocument\b/i.test(`${title} ${body}`))
      .map(([title, body]) => ({ title: title.replace(/\s*\([\d,]+\)\s*$/, ""), body }))
  );
}

export function parseBotSettings(raw: unknown, opts: { requireEnabled?: boolean } = {}): ParsedBotSettings {
  const s = (raw && typeof raw === "object" ? raw : {}) as StoredBotSettings;
  if (opts.requireEnabled !== false && s.enabled !== true) return { ok: false, problem: "The booking bot is off for this number." };
  const hotelName = typeof s.hotelName === "string" ? s.hotelName.trim() : "";
  if (hotelName.length < 2 || hotelName.length > 80) return { ok: false, problem: "Write the hotel's name (shown in the greeting)." };
  const alertRaw = typeof s.alertEmail === "string" ? s.alertEmail.trim() : "";
  const alertEmail = alertRaw ? parseEmail(alertRaw) : null;
  if (alertRaw && alertEmail !== alertRaw.toLowerCase()) return { ok: false, problem: "The alert email is not a valid address." };
  const alert = alertEmail ? { alertEmail } : {};
  const testing = s.audience === "test" || (s.bookingMode === "staff" && s.audience !== "all");
  const testNumbers = testing ? parseTestNumbers(s.testNumbers) : [];
  if (testing) {
    // A test must not block a room or send Meta a Purchase, and only a bot that books by itself can do that.
    if (s.bookingMode !== "staff") return { ok: false, problem: "A test needs \"Staff\" under Who makes the booking, so that no real booking is made." };
    if (!testNumbers) return { ok: false, problem: "One of the test numbers is not a phone number. Write one per line, like 0300 1234567." };
    if (!testNumbers.length) return { ok: false, problem: "Write the phone numbers that may test the bot, or choose \"All guests\"." };
    if (testNumbers.length > MAX_TEST_NUMBERS) return { ok: false, problem: `At most ${MAX_TEST_NUMBERS} test numbers.` };
  }
  if (s.bookingMode === "staff") {
    // The bot takes no money and holds no room here, so none of the payment settings are needed. The alert is: without it
    // a guest who is ready to book would wait and nobody would know.
    // The answers are not settings: they come from the knowledge base (topicsFromKb).
    if (!alertEmail) return { ok: false, problem: "Write the email that staff alerts go to (one that is open on the reception phone)." };
    return { ok: true, config: { hotelName, staffBooks: true, ...(testNumbers?.length ? { testNumbers } : {}), alertEmail, advance: { mode: "none", value: 0 }, holdMinutes: 120, paymentText: "", refundNote: "", info: [] } };
  }
  const mode = s.advanceMode === "none" ? "none" : s.advanceMode === "first_night" ? "first_night" : s.advanceMode === "percent" ? "percent" : null;
  if (!mode) return { ok: false, problem: "Choose the advance: a percent of the total, the first night, or none (pay at the hotel)." };
  const paymentText = typeof s.paymentText === "string" ? s.paymentText.trim() : "";
  // Payment details are needed whenever a guest may have to pay in advance. With "none" they are optional (a hotel offer
  // that needs advance payment is then explained by staff).
  if (mode !== "none" && (paymentText.length < 10 || paymentText.length > 600)) return { ok: false, problem: "Write how guests pay the advance (account number and name), 10 to 600 characters." };
  if (mode === "none" && paymentText.length > 600) return { ok: false, problem: "The payment text can be at most 600 characters." };
  const refundNote = typeof s.refundNote === "string" ? s.refundNote.trim() : "";
  if (refundNote.length > 200) return { ok: false, problem: "The refund note can be at most 200 characters." };
  const value = Number(s.advanceValue);
  if (mode === "percent" && !(value >= 1 && value <= 100)) return { ok: false, problem: "The advance percent must be between 1 and 100." };
  const hold = Number(s.holdMinutes);
  if (mode !== "none" && !(hold >= 15 && hold <= 1440)) return { ok: false, problem: "Hold the room for 15 minutes to 24 hours." };
  return {
    ok: true,
    config: {
      hotelName,
      ...alert,
      advance: { mode, value: mode === "percent" ? Math.round(value) : 0 },
      holdMinutes: mode === "none" && !(hold >= 15 && hold <= 1440) ? 120 : Math.round(hold),
      paymentText,
      refundNote,
      info: cleanInfoTopics(s.info),
    },
  };
}
