// What a guest types that is for a person, not for the bot: the "Always hand over" and "No approved answer yet" lists of
// the hotels' KB doc `guest-faq-bot`. In English and in Roman Urdu. The bot never answers these itself.

const FOR_STAFF: [RegExp, string][] = [
  [/\b(complain\w*|shikayat|not working|rude|dirty|ganda|gandi|badtameez\w*|worst|lost and found|left my|reh ga(ya|yi|i))\b/i, "The guest has a complaint or a problem."],
  [/\b(invoice|bill|receipt|raseed)\b/i, "The guest asks about a bill or a receipt."],
  [/\b((last|final|best|special) (price|rates?)|(price|rate|kuch|thora|thoda|kiraya)\b.{0,20}\b(kam|less|lower|reduce)|kam (karo|kar|karein|kardo|krdo|krein)|(too|very|bohat|bahut|buhat|boht) (expensive|high|zyada|mehnga|mehenga)|mehn?ga|cheaper|more discount|booking\.? ?com|agoda|expedia)\b/i, "The guest wants a better price."],
  [/\b(\d+|few|some|chand|kuch) ?(hours?|hrs?|ghant[ae]?y?)\b.{0,20}\b(stay|room|rent|only|ke liye|k liye|chahiye)|\b(short|hourly|day) ?(stay|use)\b|\b(stay|room)\b.{0,20}\b(\d+|few) ?(hours?|hrs?|ghant[ae]?y?)\b|^hours? stay\b/i, "The guest asks about a stay of a few hours."],
  // "I'm coming for a wedding, need a room" is an ordinary guest: only what the hotel must arrange counts.
  [/\b(monthly|for a month|\d+ months?|mahin[ae] (ke|k|ka) |corporate|delegation|barat|hall|conference|birthday|decoration|group (booking|rates?|of|hai))|\b(wedding|shaa?di|event|party|meeting|company)\b.{0,20}\b(rates?|function|arrange\w*|package)\b/i, "The guest asks about a group, a company, an event or a long stay."],
  [/\b(couples?|unmarried|nikah ?nama|girlfriend|gf)\b.{0,30}(\?|\b(allow\w*|safe|ok|rules?|policy|hai|chahiye|need\w*|can)\b)|\b(allow\w*|safe|can)\b.{0,30}\bcouples?\b|\bnikah ?nama\b/i, "The guest asks about the rules for couples."],
  [/\b(jazz ?cash|easy ?paisa|card|visa card|master ?card|raast|account number|lift|elevator|generator|driver)\b/i, "The guest asks something the bot has no approved answer for."],
];
const BOOKED = /\b(booking|reservation|dates?|room|stay)\b/i;
const CHANGE = /\b(cancel\w*|change|modify|extend|postpone|reschedule|shift|badal\w*|barha\w*)\b/i;
const MINE = /\b(my|mine|our|meri|mera|mere|apni|apna|hamari|humari|i want to|i need to|karni|karna|kar ?d(o|ein|en|ain))\b/i;
const MANY_ROOMS = /\b([2-9]|1\d|two|three|four|five|teen|char|paanch)\s+(?:separate |alag )?(rooms?|kamr\w+|suites?)\b|\bdo (alag )?kamr\w+/i;
const MANY_PEOPLE = /\b(9|[1-9]\d)\s*(adults?|persons?|people|guests?|bande|log|members?)\b|\b([7-9]|[1-9]\d)\s*(child(ren)?|kids?|bach\w+)\b/i;

/** Why this message is for staff, or null. */
export function forStaff(said: string): string | null {
  return FOR_STAFF.find(([words]) => words.test(said))?.[1] ?? null;
}

/** "I want to cancel my booking", "meri date change kar dein": not a question about the hotel's rules. */
export const wantsChange = (said: string) => CHANGE.test(said) && (MINE.test(said) || (BOOKED.test(said) && !/\?|policy/i.test(said)));

/** More rooms or people than the bot can price: it offers one room. */
export const wantsMany = (said: string) => MANY_ROOMS.test(said) || MANY_PEOPLE.test(said);

export const THANKS = /^(ok(ay)?[ ,.!]*)?(thanks?( you)?( so much| a lot)?|thank u|thx|shukriya|shukria|jazak\w*( allah\w*)?( khair\w*)?|meh?rbani|great|good|nice|acha|achha|theek hai|thek hai|thik hai|ok(ay)?|👍|🙏)( (ji|bhai|sir|dear))?\W*$/iu;
