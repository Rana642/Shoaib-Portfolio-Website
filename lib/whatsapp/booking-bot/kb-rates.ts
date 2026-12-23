// The hotel's rooms and what a stay costs, from its own knowledge base: the docs `facts/rooms`, `facts/rates-tax` and
// `facts/deals`. Nothing comes from the hotel's website, and nothing is guessed: a fact marked TO CONFIRM is left out, and
// without a confirmed rate there is no price, so the guest goes to staff. Which rooms are free is not known here yet
// (Shoaib, 23 Dec 2026: the inventory will be in the knowledge base too): staff check it before they book.

import type { HotelApi } from "./common";
import { nightsBetween, todayKarachi } from "./parse";

export const KB_ROOMS_DOC = { docType: "facts", slug: "rooms" };
export const KB_RATES_DOC = { docType: "facts", slug: "rates-tax" };
export const KB_DEALS_DOC = { docType: "facts", slug: "deals" };

type RoomRate = { name: string; standard: number; offer: number; adults: number; children: number };
type Deal = { name: string; percent: number; minDaysAhead?: number; maxDaysAhead?: number; minNights?: number; weekdays?: number[]; from?: string; to?: string; ends?: string };
export type KbRates = { rooms: RoomRate[]; taxPercent: number; deals: Deal[]; dealsInAdvance: boolean };

const OPEN = /to confirm/i;
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/** The first table whose first column has this heading, as rows of cells; row 0 is the header. */
function table(doc: string, first: RegExp): string[][] {
  const lines = doc.split("\n").map((l) => l.trim());
  const start = lines.findIndex((l) => l.startsWith("|") && first.test(l.split("|")[1].trim()));
  if (start < 0) return [];
  const end = lines.findIndex((l, i) => i > start && !l.startsWith("|"));
  const rows = lines.slice(start, end < 0 ? undefined : end).filter((l, i) => i !== 1 && !OPEN.test(l));
  return rows.map((l) => l.replace(/^\||\|$/g, "").split("|").map((c) => c.replace(/\*/g, "").trim()));
}
const money = (cell?: string) => (/^(rs\.?\s*)?\d[\d,]*$/i.test(cell ?? "") ? Number(cell!.replace(/\D/g, "")) : 0);

/** A deal's condition in the words the doc uses. Null when a part of it isn't understood: then the deal is not offered. */
function readDeal([name, discount, condition]: string[]): Deal | null {
  const percent = Number(discount?.match(/^(\d{1,2})%$/)?.[1] ?? 0);
  if (!name || !percent || !condition) return null;
  const deal: Deal = { name, percent };
  for (const part of condition.split(/,\s*|\.\s*/).map((p) => p.trim().toLowerCase()).filter(Boolean)) {
    let m: RegExpMatchArray | null;
    if ((m = part.match(/^booked (\d+) or more days before check-in$/))) deal.minDaysAhead = Number(m[1]);
    else if ((m = part.match(/^(\d+) or more nights$/))) deal.minNights = Number(m[1]);
    else if (part === "check-in today or tomorrow") deal.maxDaysAhead = 1;
    else if ((m = part.match(/^check-in day ([a-z]{3}(?:\/[a-z]{3})*)$/)) && m[1].split("/").every((d) => DAYS.includes(d))) deal.weekdays = m[1].split("/").map((d) => DAYS.indexOf(d));
    else if ((m = part.match(/^booked (\d\d:\d\d) to (\d\d:\d\d) pakistan time$/))) [, deal.from, deal.to] = m;
    else if ((m = part.match(/^ends (\d{1,2}) ([a-z]{3,9}) \d{4}$/))) {
      const end = new Date(`${part.slice(5)} UTC`);
      // 31 Feb would silently become 3 March.
      if (Number.isNaN(end.getTime()) || end.getUTCDate() !== Number(m[1])) return null;
      deal.ends = end.toISOString().slice(0, 10);
    }
    else return null;
  }
  return deal;
}

/** "2 adults + 1 child", "3 adults" or "2". */
function readGuests(cell?: string): { adults: number; children: number } | null {
  const m = cell?.match(/^(\d{1,2})(?: adults?)?(?:\s*\+\s*(\d) child(?:ren)?)?$/i);
  return m ? { adults: Number(m[1]), children: Number(m[2] ?? 0) } : null;
}

/** Null when a doc is missing, the tax is not confirmed, no room has a rate, or the doc says the bot must not quote prices. */
export function ratesFromKb({ rooms: roomsDoc, rates: ratesDoc, deals: dealsDoc }: { rooms?: string; rates?: string; deals?: string }, log?: (line: string) => void): KbRates | null {
  if (!roomsDoc || !ratesDoc || !dealsDoc || /\bbot do(es)? not quote prices/i.test(ratesDoc)) return null;
  const tax = ratesDoc.split("\n").find((l) => /^[-*\s]*tax[*\s]*:/i.test(l));
  const percent = tax && !OPEN.test(tax) ? tax.match(/:[*\s]*\+?\s*(\d{1,2}(?:\.\d+)?)\s*%/)?.[1] : undefined;
  if (percent === undefined) return null;

  const [head = [], ...rows] = table(ratesDoc, /^room$/i);
  const standardAt = head.findIndex((h) => /^(standard|rate)\b/i.test(h));
  const offerAt = head.findIndex((h) => /^offer\b/i.test(h));
  const [roomHead = [], ...roomRows] = table(roomsDoc, /^room$/i);
  const guestsAt = roomHead.findIndex((h) => /^guests\b/i.test(h));
  const rooms = rows.flatMap((r) => {
    const standard = money(r[standardAt]);
    const offer = offerAt < 0 ? standard : money(r[offerAt]);
    const guests = readGuests(roomRows.find((x) => x[0] === r[0])?.[guestsAt]);
    if (r[0] && guests && standard > 0 && offer > 0 && offer <= standard) return [{ name: r[0], standard, offer, ...guests }];
    log?.(`knowledge base: "${r[0]}" has no clear rate or number of guests, so it is not offered`);
    return [];
  });
  if (!rooms.length) return null;

  const deals = table(dealsDoc, /^deal$/i).slice(1).flatMap((r) => {
    const deal = readDeal(r);
    if (!deal) log?.(`knowledge base: the deal "${r[0]}" has a discount or condition the bot can't read, so it is not offered`);
    return deal ?? [];
  });
  const dealsInAdvance = dealsDoc.split("\n").some((l) => /\bfull advance\b/i.test(l) && !/\bno (full )?advance\b|\bnot (required|needed)\b/i.test(l) && !OPEN.test(l));
  return { rooms, taxPercent: Number(percent), deals, dealsInAdvance };
}

const PLAIN = new Set(["room", "rooms", "suite", "standard", "executive", "deluxe", "the"]);
const words = (name: string) => [...new Set(name.toLowerCase().split(/[^a-z]+/).filter((w) => w && w !== "room" && w !== "rooms"))];

/** The one name for the same room ("King Room" is "Executive King"). Undefined when none, or more than one, fits. */
export function sameRoomName(name: string, names: string[]): string | undefined {
  const own = words(name);
  const ranked = names
    .map((n) => ({ n, shared: words(n).filter((w) => own.includes(w)) }))
    .filter((x) => x.shared.some((w) => !PLAIN.has(w)))
    .sort((a, b) => b.shared.length - a.shared.length);
  return ranked.length && ranked[0].shared.length !== ranked[1]?.shared.length ? ranked[0].n : undefined;
}

type Quote = HotelApi["quote"];

function priceOf(kb: KbRates, room: RoomRate, stay: Parameters<Quote>[0], now: Date) {
  const nights = Math.max(1, nightsBetween(stay.checkIn, stay.checkOut));
  const ahead = nightsBetween(todayKarachi(now), stay.checkIn);
  const time = new Date(now.getTime() + 5 * 3_600_000).toISOString().slice(11, 16);
  const weekday = new Date(`${stay.checkIn}T00:00:00Z`).getUTCDay();
  const fits = (d: Deal) =>
    ahead >= (d.minDaysAhead ?? 0) && ahead <= (d.maxDaysAhead ?? Infinity) && nights >= (d.minNights ?? 0) &&
    (!d.weekdays || d.weekdays.includes(weekday)) && (!d.from || !d.to || (time >= d.from && time <= d.to)) && (!d.ends || stay.checkIn <= d.ends);
  // One deal per booking: the biggest discount off the standard rate, and only when it beats the offer.
  const best = Math.max(0, ...kb.deals.filter(fits).map((d) => d.percent));
  const dealRate = Math.round(room.standard * (1 - best / 100));
  const deal = dealRate < room.offer;
  const preTax = (deal ? dealRate : room.offer) * nights;
  const total = Math.round(preTax * (1 + kb.taxPercent / 100));
  return { total, preTax, perNight: Math.round(total / nights), nights, requiresAdvance: deal && kb.dealsInAdvance };
}

/**
 * The rooms that fit the guests, with the price of the stay. `known` are the room names guests see elsewhere (on the
 * photos), so a room has one name in the whole chat.
 */
export const quoteFromKb = (kb: KbRates | null, known: string[], now: () => Date): Quote => async (stay) => {
  if (!kb) return { ok: false, error: "The knowledge base has no confirmed room rates." };
  const rooms = kb.rooms.map((r) => {
    // A child may take an adult's place in the room, but never the other way round.
    const fits = stay.adults <= r.adults && stay.adults + stay.children <= r.adults + r.children;
    return { roomId: r.name, name: sameRoomName(r.name, known) ?? r.name, refundable: true, ...priceOf(kb, r, stay, now()), available: fits, ...(fits ? {} : { reason: `Sleeps up to ${r.adults + r.children} guests.` }) };
  });
  return { ok: true, nights: rooms[0].nights, rooms };
};
