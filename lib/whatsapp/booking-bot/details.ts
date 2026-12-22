// Reading a whole booking request written in one message: "25 Dec, 2 nights, 2 adults, Ali Khan". Any part may be missing,
// and a later message ("3 adults", "make it 27 Dec") changes only what it says. Pure functions, no I/O.

import { addDays, isoDate, MONTHS, nightsBetween, parseEmail, parseName, todayKarachi, validDate } from "./parse";

export type Details = {
  checkIn?: string;
  nights?: number;
  adults?: number;
  children?: number;
  guestName?: string;
  guestEmail?: string;
  /** A date written without a year that has just passed. It is only a guess that next year is meant, so the guest is asked. */
  passed?: { date: string; nextYear: string };
};

/** What the bot has just asked, so that a bare "2" is read as the answer to it. */
export type Asked = "nights" | "guests" | "name" | null;

const MONTH = Object.keys(MONTHS).sort((a, b) => b.length - a.length).join("|");
const TH = "(?:st|nd|rd|th)?";
/** "Friday" is the next Friday. Short forms ("sun", "sat") are ordinary words, so they are left out. */
const WEEKDAYS: Record<string, number> = { sunday: 0, itwar: 0, monday: 1, peer: 1, tuesday: 2, mangal: 2, wednesday: 3, budh: 3, thursday: 4, jumerat: 4, friday: 5, juma: 5, jumma: 5, saturday: 6 };
const NOT_DATE = "(?!\\s*(?:nights?|raat|raatein|days?|din|adults?|persons?|people|guests?|child|kids?|rooms?|[ap]m\\b))";
const NIGHTS = /\b(\d{1,2})\s*(?:nights?|raat(?:ein|en|on)?|days?|din)\b/;
const ADULTS = /\b(\d{1,2})\s*(?:adults?|persons?|people|guests?|bande|log|admi|aadmi|members?)\b/;
const CHILDREN = /\b(\d{1,2})\s*(?:child(?:ren)?|kids?|bache|bachay|bachy|bacha|bacchay?|baccha|bachon)\b/;
/** A date this far away was more likely last week's than next year's. */
const FAR_DAYS = 180;

/** "do raat", "two adults": numbers in words, only right before what they count. */
const COUNTS: Record<string, number> = { one: 1, a: 1, ek: 1, aik: 1, two: 2, do: 2, three: 3, teen: 3, four: 4, char: 4, chaar: 4, five: 5, paanch: 5, panch: 5 };
const COUNT_WORDS = new RegExp(`\\b(?:${Object.keys(COUNTS).join("|")})\\b(?=\\s+(?:nights?|raat|raatein|raaton|days?|din|adults?|persons?|people|guests?|bande|log|kids?|child|children|bach\\w+)\\b)`, "g");
const ALONE = /\b(just me|only me|me only|alone|akel[aei]|single person)\b/;
const PAIR = /\b(?:me and my|with(?: my)?|my|meri|mera|hum) (?:wife|husband|friend|biwi|mother|father|brother|sister|dost)\b|\b(?:for|hum|we are|hain) (?:a )?couple\b|\bhum dono\b/;
const WE_ARE = /\b(?:we are|we're|hum|total) (\d{1,2})\b(?! ?(?:nights?|raat|din|days?|rooms?|kamr))/;

type Found = { date: string; rolledFrom?: string };

/** The dates in the order they were written; null for one that can't be booked (31 Feb, last year), so that "31 Feb to 2 Mar" is not read as 2 Mar. */
function findDates(t: string, today: string): (Found | null)[] {
  const year = Number(today.slice(0, 4));
  const resolve = (d: number, m: number, y?: number): Found | null => {
    if (y !== undefined) return validDate(y, m, d) ? { date: isoDate(y, m, d) } : null;
    if (validDate(year, m, d) && isoDate(year, m, d) >= today) return { date: isoDate(year, m, d) };
    if (!validDate(year + 1, m, d)) return null;
    const date = isoDate(year + 1, m, d);
    return validDate(year, m, d) && nightsBetween(today, date) > FAR_DAYS ? { date, rolledFrom: isoDate(year, m, d) } : { date };
  };
  const full = (y: string | undefined) => (y === undefined ? undefined : y.length === 2 ? 2000 + Number(y) : Number(y));
  // "25-27 Dec" and "Dec 25 to 27" say the month once.
  const text = t
    .replace(new RegExp(`\\b(\\d{1,2})${TH}\\s*(?:-|–|to|till|until|se)\\s*(\\d{1,2})${TH}\\s+(${MONTH})\\b`, "g"), "$1 $3 to $2 $3")
    .replace(new RegExp(`\\b(${MONTH})\\s+(\\d{1,2})${TH}\\s*(?:-|–|to|till|until|se)\\s*(\\d{1,2})${TH}\\b(?!\\s*(?:${MONTH})\\b)`, "g"), "$2 $1 to $3 $1");
  const any = new RegExp(
    [
      "\\b(\\d{4})-(\\d{1,2})-(\\d{1,2})\\b",
      `\\b(\\d{1,2})[/-](\\d{1,2})(?:[/-](\\d{4}|\\d{2}))?\\b${NOT_DATE}`,
      `\\b(\\d{1,2})${TH}(?:\\s+of)?\\s*(${MONTH})\\b(?:\\s+(\\d{4}))?`,
      `\\b(${MONTH})\\s+(\\d{1,2})${TH}\\b(?:\\s+(\\d{4}))?${NOT_DATE}`,
      "\\b(day after tomorrow|parson?)\\b",
      "\\b(tomorrow|tmrw|tmr|kal)\\b",
      "\\b(today|aaj|tonight)\\b",
      `\\b(${Object.keys(WEEKDAYS).join("|")})\\b`,
    ].join("|"),
    "g"
  );
  const out: (Found | null)[] = [];
  for (const m of text.matchAll(any)) {
    const f = m[1] ? resolve(+m[3], +m[2], +m[1])
      : m[4] ? resolve(+m[4], +m[5], full(m[6]))
      : m[7] ? resolve(+m[7], MONTHS[m[8]], full(m[9]))
      : m[10] ? resolve(+m[11], MONTHS[m[10]], full(m[12]))
      : m[16] ? { date: addDays(today, ((WEEKDAYS[m[16]] - new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7) + 1) }
      : { date: addDays(today, m[13] ? 2 : m[14] ? 1 : 0) };
    out.push(f && f.date >= today && f.date <= addDays(today, 366) ? f : null);
  }
  return out;
}

/** "Peer" (Monday) is also a name, so it stays. */
const DAY_WORDS = Object.keys(WEEKDAYS).filter((w) => w !== "peer").join("|");
/** Dates and counts, to be taken out of a message before looking for a name. */
const NUMBERS = new RegExp(
  `\\b(?:\\d{4}-\\d{1,2}-\\d{1,2}|\\d{1,2}[/-]\\d{1,2}(?:[/-]\\d{2,4})?|\\d{1,2}${TH}(?:\\s*(?:-|–|to|till|se)\\s*\\d{1,2}${TH})?\\s*(?:${MONTH})\\b(?:\\s+\\d{4})?|(?:${MONTH})\\s+\\d{1,2}${TH}(?:\\s+\\d{4})?|\\d{1,2}\\s*(?:nights?|raat(?:ein|en|on)?|days?|din|adults?|persons?|people|guests?|bande|log|members?|child(?:ren)?|kids?|bach[ae]y?|baccha|bachon)|day after tomorrow|today|tomorrow|kal|aaj|parson?|${DAY_WORDS})\\b`,
  "i"
);

/** Words that show a piece of the message is not a name. */
const NOT_NAME = /\b(rooms?|king|triple|suite|junior|double|single|twin|deluxe|family|couple|husband|wife|friends?|book|booking|need|want|please|plz|pls|hi|hello|hey|salam|aoa|nights?|adults?|child|children|kids?|persons?|people|guests?|chahiye|chahie|hai|hain|check|from|to|till|today|tomorrow|kal|aaj|with|for|we|are|is|and|or|the|my|me|i|breakfast|email|name|advance|price|rates?|available|only|yes|no|ok|okay|thanks|thank|you|u|menu|staff|change|instead|dates?|cancel|actually|final|what|when|where|how|why|do|does|have|this|that|it|will|would|not|be|in|on|at|of|a|an|good|last|discount|free|sir|bhai|jee|ji|dear|aoa|assalam|alaikum|kamr\w+|chahiy?e|chaiye|log|raat|raatein|wal[aei]|aur|ya|ke|k|ka|ki|ko|se|say|tak|liye|lye|mein|main|mai|hum|mujhe|mujhay|kya|kab|kahan|kitn\w*|kar|karo|karna|karni|karun|kar(?:ein|dein|do)|de|dein|do|den|mil|jay?e|ga|gi|hoga|hogi|haan?|han|nahi|nhi|theek|thek|thik|bhej|acha|achha|shukriya|bachay?|bache|bacch\w*|biwi|parson?|(?:mon|tues|wednes|thurs|fri|satur|sun)day|weekend|next|cheap\w*|options?|urgent\w*|early|late|morning|evening|night|stay\w*|hotel|multan|arriv\w*|coming|leaving|budget|best|only|total|per|both|couples?|wedding|meeting|adult|location|address|photos?|pics?|pictures?|tasv\w*|discount)\b/i;

const isName = (p: string) => WEEKDAYS[p.toLowerCase()] === undefined && !/[\d@?]/.test(p) && p.split(/\s+/).length <= 5 && !NOT_NAME.test(p) && !new RegExp(`\\b(?:${MONTH})\\b`, "i").test(p) && !!parseName(p);
const NAMED = /\b(?:(?:guest'?s? |mera |meray? |hamara )?(?:name|naam|nam)(?: change)?)\s*(?:is|to|kar(?:ke)?|:|-|=)?\s*([\p{L}\p{M} .'-]{2,60})/iu;

/** The name in a message: said as one ("my name is", "mera naam ... hai"), a part between commas, or all that is left. */
function findName(raw: string): string | undefined {
  const said = raw.match(NAMED)?.[1]?.replace(/\s+(?:hai|hy|h|and|from|for|aur|se|kar|kr|likh|rakh)\b.*$/i, "").trim();
  if (said && isName(said)) return parseName(said)!;
  const parts = raw.split(/[,\n;]+/).map((p) => p.trim()).filter(Boolean);
  if (parts.length > 1) {
    const names = parts.filter(isName);
    if (names.length) return names.length === 1 ? parseName(names[0])! : undefined;
  }
  // "25 dec 2 nights 2 adults Ali Khan": what is left after the numbers. Two words at least, so a stray word is no name.
  const left = raw.replace(new RegExp(COUNT_WORDS, "gi"), (w) => String(COUNTS[w.toLowerCase()])).replace(new RegExp(NUMBERS, "gi"), " , ").split(/[,\n;]+/).map((p) => p.trim()).filter(Boolean);
  return left.length === 1 && left[0] !== raw.trim() && left[0].includes(" ") && isName(left[0]) ? parseName(left[0])! : undefined;
}

/** What a typed message says about a booking. `known` is what the guest has told before; empty when the message says nothing. */
export function readDetails(raw: string, now: Date, asked: Asked = null, known: { checkIn?: string } = {}): Details {
  const today = todayKarachi(now);
  const out: Details = {};
  const guestEmail = parseEmail(raw);
  if (guestEmail) out.guestEmail = guestEmail;
  const rest = raw.replace(/\S+@\S+/g, " ");
  const t = rest.toLowerCase().replace(/[,;\n]/g, " , ").replace(/\.(?=\s|$)/g, " ").replace(/[ \t]+/g, " ").trim().replace(COUNT_WORDS, (w) => String(COUNTS[w]));

  const [first, second] = findDates(t, today);
  if (first && !second && known.checkIn && first.date > known.checkIn && /\b(check ?-?out|leave|leaving|till|until|tak|upto|up to)\b/.test(t)) {
    out.nights = nightsBetween(known.checkIn, first.date);
  } else if (first) {
    if (first.rolledFrom) out.passed = { date: first.rolledFrom, nextYear: first.date };
    else out.checkIn = first.date;
    if (second && second.date > first.date) out.nights = nightsBetween(first.date, second.date);
  }
  const bare = t.match(/^(\d{1,2})$/)?.[1];
  // "2 raat nahi 4 raat": the last one counts.
  const nights = [...t.matchAll(new RegExp(NIGHTS, "g"))].at(/\b(nahi|nhi|not|instead)\b/.test(t) ? -1 : 0)?.[1] ?? (asked === "nights" ? bare : undefined);
  if (nights) out.nights = Number(nights);
  if (out.nights !== undefined && !(out.nights >= 1 && out.nights <= 30)) delete out.nights;

  const adults = Number(t.match(ADULTS)?.[1] ?? t.match(WE_ARE)?.[1] ?? (ALONE.test(t) ? 1 : PAIR.test(t) ? 2 : undefined) ?? (asked === "guests" ? bare : undefined));
  if (adults >= 1 && adults <= 8) out.adults = adults;
  const children = t.match(CHILDREN)?.[1];
  if (children !== undefined && Number(children) <= 6) out.children = Number(children);

  const alone = rest.trim();
  const name = findName(rest) ?? (asked === "name" && !Object.keys(out).length && isName(alone) ? parseName(alone)! : undefined);
  if (name) out.guestName = name;
  return out;
}
