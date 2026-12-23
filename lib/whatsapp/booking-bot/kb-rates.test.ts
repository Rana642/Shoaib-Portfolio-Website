import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { quoteFromKb, ratesFromKb, sameRoomName } from "./kb-rates";

// The layout of the real docs (Hotel Elegant, 23 Dec 2026).
const ROOMS = `# Elegant facts: rooms

| Room | Rooms | Guests | Size |
|---|---|---|---|
| Executive King | 6 | 2 adults | 345 sq ft |
| Standard Triple | 2 | 3 adults | 270 sq ft |
| Junior Suite | 3 | 2 adults + 1 child | 505 sq ft |
| Family Suite | 3 | 4 adults + 1 child | 525 sq ft |
`;
const RATES = `# Hotel Elegant: room rates and tax
Status: SET BY SHOAIB 2026-12-03. CLIENT CONFIRMATION PENDING (rates form sent 2026-12-21, no answer yet).

| Room | Standard | Offer (20% off) |
|---|---|---|
| Executive King | 8,125 | 6,500 |
| Standard Triple | 9,500 | 7,600 |
| Junior Suite | 11,250 | 9,000 |
| Family Suite | 15,000 | 12,000 |

- Tax: +26% (GST 16% + city tax 10%), added at booking. Show prices as "+ taxes".

**Old rates, wrong if seen anywhere (standard/offer):** 7,500/6,000 · 8,000/6,400
`;
const DEALS = `# Hotel Elegant: deals
| Deal | Discount off standard rate | Condition |
|---|---|---|
| Early Booking | 25% | booked 7 or more days before check-in |
| Long Stay | 25% | 3 or more nights |
| Last Minute | 30% | check-in today or tomorrow, check-in day Thu/Fri/Sat, booked 15:00 to 23:59 Pakistan time. Ends 31 Dec 2026 |

| Room | 25% deal | 30% deal |
|---|---|---|
| Executive King | 6,094 | 5,688 |

- Deals need FULL advance payment: see \`payment-cancellation\`.

TO CONFIRM (Shoaib): does Last Minute continue after 31 Dec 2026?
`;
const docs = (over: object = {}) => ratesFromKb({ rooms: ROOMS, rates: RATES, deals: DEALS, ...over });
const KNOWN = ["King Room", "Standard Triple Room", "Junior Suite", "Family Suite", "Presidential Suite"];

/** The King Room for a stay, asked at a moment in Pakistan time. */
async function king(checkIn: string, checkOut: string, at = "2026-12-23T10:00:00+05:00", kb = docs()) {
  const q = await quoteFromKb(kb, KNOWN, () => new Date(at))({ checkIn, checkOut, adults: 2, children: 0 });
  assert.ok(q.ok);
  return q.rooms[0];
}

describe("prices from the knowledge base", () => {
  it("the offer rate plus tax, under the name guests see on the photos", async () => {
    const r = await king("2026-12-28", "2026-12-30");
    assert.deepEqual([r.name, r.preTax, r.total, r.perNight, r.requiresAdvance], ["King Room", 13000, 16380, 8190, false]);
  });

  it("each deal only under its own conditions; the biggest one wins and is paid in advance", async () => {
    const rate = async (...a: Parameters<typeof king>) => { const r = await king(...a); return [r.preTax! / r.nights, r.requiresAdvance]; };
    assert.deepEqual(await rate("2026-12-30", "2026-12-31"), [6094, true]); // 7 days ahead
    assert.deepEqual(await rate("2026-12-29", "2026-12-30"), [6500, false]); // 6 days ahead
    assert.deepEqual(await rate("2026-12-25", "2026-12-28"), [6094, true]); // 3 nights
    assert.deepEqual(await rate("2026-12-24", "2026-12-25", "2026-12-23T15:00:00+05:00"), [5688, true]); // Thursday, asked on Wednesday afternoon
    assert.deepEqual(await rate("2026-12-24", "2026-12-25", "2026-12-23T14:59:00+05:00"), [6500, false]); // too early in the day
    assert.deepEqual(await rate("2026-12-23", "2026-12-24", "2026-12-23T16:00:00+05:00"), [6500, false]); // a Wednesday
    assert.deepEqual(await rate("2026-12-24", "2026-12-27", "2026-12-23T16:00:00+05:00"), [5688, true]); // both deals fit
    assert.deepEqual(await rate("2027-01-01", "2027-01-02", "2026-12-31T16:00:00+05:00"), [6500, false]); // a Friday after the deal ended
  });

  it("only rooms for that many guests", async () => {
    const fits = async (adults: number, children: number) => {
      const q = await quoteFromKb(docs(), KNOWN, () => new Date("2026-12-23T05:00:00Z"))({ checkIn: "2026-12-26", checkOut: "2026-12-27", adults, children });
      return q.ok ? q.rooms.filter((r) => r.available).map((r) => r.name) : null;
    };
    assert.deepEqual(await fits(2, 1), ["Standard Triple Room", "Junior Suite", "Family Suite"]);
    assert.deepEqual(await fits(1, 1), ["King Room", "Standard Triple Room", "Junior Suite", "Family Suite"]);
    assert.deepEqual(await fits(3, 0), ["Standard Triple Room", "Family Suite"]);
    assert.deepEqual(await fits(6, 0), []);
  });

  it("no guess: without a confirmed fact there is no price", async () => {
    assert.equal(docs({ rates: undefined }), null);
    assert.equal(docs({ deals: undefined }), null);
    assert.equal(docs({ rooms: undefined }), null);
    assert.equal(docs({ rates: RATES.replace("added at booking.", "TO CONFIRM with the client.") }), null);
    assert.equal(docs({ rates: `${RATES}\n- Ads, posts and the bot do not quote prices until Shoaib says yes.` }), null);
    const kb = docs({ rates: RATES.replace("| 7,600 |", "| 7,600 TO CONFIRM |").replace("| 9,000 |", "| ask |") });
    assert.deepEqual(kb?.rooms.map((r) => r.name), ["Executive King", "Family Suite"]);
    assert.equal((await quoteFromKb(null, [], () => new Date())({ checkIn: "2026-12-26", checkOut: "2026-12-27", adults: 2, children: 0 })).ok, false);
  });

  it("a deal in words the bot can't read is not offered, and is logged", () => {
    const lines: string[] = [];
    const kb = ratesFromKb({ rooms: ROOMS, rates: RATES, deals: DEALS.replace("3 or more nights", "3 or more nights, not on Eid") }, (l) => lines.push(l));
    assert.deepEqual(kb?.deals.map((d) => d.name), ["Early Booking", "Last Minute"]);
    assert.match(lines.join(), /Long Stay/);
    assert.deepEqual(ratesFromKb({ rooms: ROOMS, rates: RATES, deals: DEALS.replace("31 Dec 2026", "31 Feb 2027") }, () => {})?.deals.map((d) => d.name), ["Early Booking", "Long Stay"]);
  });

  it("an advance that is not required is not asked for", () => {
    assert.equal(docs()?.dealsInAdvance, true);
    assert.equal(docs({ deals: DEALS.replace(/- Deals need FULL advance.*/, "- Full advance payment is not required.") })?.dealsInAdvance, false);
  });

  it("one rate column and 'no advance' (Shiza Inn, Silver Sand)", () => {
    const kb = docs({ rooms: ROOMS.replace("2 adults |", "2 |"), rates: RATES.replace(/ \| Offer.*/, " |").replace("Standard", "Rate").replace(/(\| [\d,]+) \| [\d,]+ \|/g, "$1 |"), deals: DEALS.replace(/- Deals need.*/, "- Pay at the hotel, no advance.") });
    assert.deepEqual([kb?.rooms[0], kb?.dealsInAdvance], [{ name: "Executive King", standard: 8125, offer: 8125, adults: 2, children: 0 }, false]);
  });

  it("finds the same room under another name, and never a doubtful one", () => {
    assert.equal(sameRoomName("Executive King", KNOWN), "King Room");
    assert.equal(sameRoomName("Junior Suite", KNOWN), "Junior Suite");
    assert.equal(sameRoomName("Executive Twin", KNOWN), undefined);
    assert.equal(sameRoomName("King", ["Deluxe King", "Executive King"]), undefined);
    assert.equal(sameRoomName("Deluxe King", ["Deluxe King", "Executive King"]), "Deluxe King");
  });
});
