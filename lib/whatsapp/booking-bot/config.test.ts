import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { hotelCanRunBot, parseBotSettings, photosFromKb, pinFromNap, topicsFromKb } from "./config";

const GOOD = { enabled: true, hotelName: "Hotel Elegant Executive Suites", advanceMode: "percent", advanceValue: 30, holdMinutes: 120, paymentText: "Easypaisa 0300 0000000 (Hotel Elegant)" };

describe("parseBotSettings", () => {
  it("accepts complete settings", () => {
    const r = parseBotSettings(GOOD);
    assert.ok(r.ok);
    if (r.ok) assert.deepEqual(r.config, { hotelName: "Hotel Elegant Executive Suites", advance: { mode: "percent", value: 30 }, holdMinutes: 120, paymentText: "Easypaisa 0300 0000000 (Hotel Elegant)", refundNote: "", info: [] });
  });

  it("numbers typed as text (from a form) are fine", () => {
    const r = parseBotSettings({ ...GOOD, advanceValue: "25", holdMinutes: "90" });
    assert.ok(r.ok && r.config.advance.value === 25 && r.config.holdMinutes === 90);
  });

  it("first night needs no percent", () => {
    const r = parseBotSettings({ ...GOOD, advanceMode: "first_night", advanceValue: undefined });
    assert.ok(r.ok && r.config.advance.mode === "first_night");
  });

  it("off, empty or missing settings never run", () => {
    for (const raw of [null, undefined, {}, "x", { ...GOOD, enabled: false }, { ...GOOD, enabled: "true" }]) assert.equal(parseBotSettings(raw).ok, false, JSON.stringify(raw));
  });

  it("each missing or silly part is named", () => {
    const cases: [object, RegExp][] = [
      [{ ...GOOD, hotelName: " " }, /hotel's name/],
      [{ ...GOOD, paymentText: "" }, /pay the advance/],
      [{ ...GOOD, paymentText: "x".repeat(700) }, /pay the advance/],
      [{ ...GOOD, advanceMode: "half" }, /Choose the advance/],
      [{ ...GOOD, advanceValue: 0 }, /percent must be/],
      [{ ...GOOD, advanceValue: 150 }, /percent must be/],
      [{ ...GOOD, holdMinutes: 5 }, /Hold the room/],
      [{ ...GOOD, holdMinutes: 5000 }, /Hold the room/],
    ];
    for (const [raw, re] of cases) {
      const r = parseBotSettings(raw);
      assert.ok(!r.ok && re.test(r.problem), JSON.stringify(raw));
    }
  });

  it("the settings form can be checked before switching on", () => {
    assert.ok(parseBotSettings({ ...GOOD, enabled: false }, { requireEnabled: false }).ok);
  });
});

describe("hotel info topics and no-advance hotels", () => {
  it("topics are trimmed, blank ones dropped, titles cut to 24 and at most 9 kept", () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ title: `Topic ${i}`, body: "Answer" }));
    const r = parseBotSettings({ ...GOOD, info: [{ title: "  Location & contact  ", body: " 77A, A Block " }, { title: "", body: "x" }, { title: "No body", body: " " }, "junk", null, { title: "A very long topic title that overflows", body: "b" }, ...many] });
    assert.ok(r.ok);
    if (r.ok) {
      assert.deepEqual(r.config.info[0], { title: "Location & contact", body: "77A, A Block" });
      assert.equal(r.config.info[1].title.length, 24);
      assert.equal(r.config.info.length, 9);
    }
  });

  it("no topics means an empty list, not an error", () => {
    const r = parseBotSettings(GOOD);
    assert.ok(r.ok && r.config.info.length === 0);
  });

  it("'none' (pay at the hotel) needs no payment text, percent or hold time", () => {
    const r = parseBotSettings({ enabled: true, hotelName: "Hotel Silver Sand Multan", advanceMode: "none" });
    assert.ok(r.ok);
    if (r.ok) assert.deepEqual(r.config.advance, { mode: "none", value: 0 });
  });

  it("every other mode still needs the payment text", () => {
    assert.equal(parseBotSettings({ ...GOOD, paymentText: "", advanceMode: "first_night" }).ok, false);
  });
});

describe("staff make the bookings", () => {
  const STAFF = { enabled: true, hotelName: "Hotel Elegant Executive Suites", bookingMode: "staff", alertEmail: "Desk@Hotel.test", audience: "all" };
  it("needs an alert email, and no payment settings", () => {
    const r = parseBotSettings(STAFF);
    assert.ok(r.ok && r.config.staffBooks === true && r.config.alertEmail === "desk@hotel.test" && r.config.advance.mode === "none");
    for (const alertEmail of ["", undefined, "desk", ".desk@hotel.test", "desk@-hotel.test", "a@b.com, c@d.com"]) {
      const bad = parseBotSettings({ ...STAFF, alertEmail });
      assert.ok(!bad.ok && /alert/i.test(bad.problem), String(alertEmail));
    }
  });
  it("settings saved before this choice existed still book by themselves", () => {
    const r = parseBotSettings(GOOD);
    assert.ok(r.ok && r.config.staffBooks === undefined);
  });
});

describe("answers from the knowledge base", () => {
  const doc = (status: string) => `# Guest FAQ

Status: ${status}

## Rules for the bot
- Never guess.

## A. Ready answers
| Topic (guests who asked, approx.) | English | Roman Urdu |
|---|---|---|
| Rate (1,140) | [Room] is Rs [live rate] per night. | x |
| Location (260) | NAP address from the \`nap\` doc. | x |
| Children (100) | Children aged 10 and above are welcome. (Younger child: hand over to staff.) | x |
| Email | See the NAP document. | x |
| [Draft] Lift | Yes. | x |
| Papers | Please bring an identity document. | x |
| Parking (15) | Yes, private parking is free. | Ji, free hai. |
| Smoking, pets | Not allowed in rooms. | x |

## B. No approved answer yet
| Topic | English |
|---|---|
| Late check-out | Free until 1 pm |
`;
  it("takes only rows written for guests, from the approved section", () => {
    assert.deepEqual(topicsFromKb(doc("APPROVED by Shoaib")), [
      { title: "Papers", body: "Please bring an identity document." },
      { title: "Parking", body: "Yes, private parking is free." },
      { title: "Smoking, pets", body: "Not allowed in rooms." },
    ]);
  });
  it("a draft, an unapproved or a missing doc gives nothing", () => {
    for (const d of [doc("DRAFT, waiting to be approved"), doc("not approved"), doc("DRAFT").replace("- Never guess.", "Status: APPROVED"), doc("DRAFT\nStatus: APPROVED"), "", null, undefined, "Status: APPROVED"]) assert.deepEqual(topicsFromKb(d), []);
  });
  it("in staff mode answers typed into the settings are ignored, so there is one source", () => {
    const r = parseBotSettings({ enabled: true, hotelName: "Hotel Elegant", bookingMode: "staff", audience: "all", alertEmail: "a@b.com", info: [{ title: "Old", body: "Old answer" }] });
    assert.ok(r.ok && r.config.info.length === 0);
  });
});

describe("which hotel can run the bot", () => {
  it("Silver Sand and Shiza Inn only with staff booking, Elegant both ways, anything else never", () => {
    assert.equal(hotelCanRunBot("silver_sand", true), true);
    assert.equal(hotelCanRunBot("silver_sand", false), false);
    assert.equal(hotelCanRunBot("elegant", false), true);
    assert.equal(hotelCanRunBot("other", true), false);
    assert.equal(hotelCanRunBot(null, true), false);
  });
});

describe("a test with chosen numbers", () => {
  const BASE = { enabled: true, hotelName: "Hotel Elegant", bookingMode: "staff", alertEmail: "a@b.com" };
  it("staff mode is a test until All guests is chosen, and a test needs numbers", () => {
    assert.equal(parseBotSettings(BASE).ok, false);
    assert.equal(parseBotSettings({ ...BASE, audience: "test", testNumbers: " \n" }).ok, false);
    const r = parseBotSettings({ ...BASE, testNumbers: "0300 1234567\n+92 300 1234567, 3017654321\n+44 7700 900123" });
    assert.deepEqual(r.ok && r.config.testNumbers, ["923001234567", "923017654321", "447700900123"]);
    const all = parseBotSettings({ ...BASE, audience: "all", testNumbers: "0300 1234567" });
    assert.equal(all.ok && all.config.testNumbers, undefined);
    assert.equal(all.ok, true);
  });
  it("refuses something that is not a number, and a bot that books by itself", () => {
    assert.equal(parseBotSettings({ ...BASE, testNumbers: "0300 1234567\nreception" }).ok, false);
    assert.equal(parseBotSettings({ ...BASE, testNumbers: "12345" }).ok, false);
    const r = parseBotSettings({ ...BASE, bookingMode: "bot", audience: "test", testNumbers: "0300 1234567", advanceMode: "none" });
    assert.match(r.ok ? "" : r.problem, /no real booking/);
  });
  it("only a test reads answers that are not approved", () => {
    const doc = "Status: DRAFT\n\n## A. Ready answers\n| Topic | English |\n|---|---|\n| Location | Gulgasht |";
    assert.deepEqual(topicsFromKb(doc), []);
    assert.deepEqual(topicsFromKb(doc, { draft: true }), [{ title: "Location", body: "Gulgasht" }]);
  });
});

describe("photos from the knowledge base", () => {
  const doc = (status: string) => `Status: ${status}\n\n## A. Ready answers\n\n| Topic | English |\n|---|---|\n| Offers | 20% off |\n\n## Room photos\n\n| Room | Photo |\n|---|---|\n| Hotel | https://hotel.test/Hotel%20Front.jpg |\n| King Room | https://hotel.test/king.jpg |\n| King Room | http://hotel.test/no-https.jpg |\n| Suite | https://hotel.test/suite.png?v=2 |\n| Suite | https://hotel.test/suite.webp |\n`;
  it("takes https JPG and PNG links, with the hotel's own photo apart, under the same approval as the answers", () => {
    assert.deepEqual(photosFromKb(doc("APPROVED")), { photos: [{ room: "King Room", url: "https://hotel.test/king.jpg" }, { room: "Suite", url: "https://hotel.test/suite.png?v=2" }], hotelPhoto: "https://hotel.test/Hotel%20Front.jpg" });
    assert.deepEqual(photosFromKb(doc("DRAFT")), { photos: [] });
    assert.equal(photosFromKb(doc("DRAFT"), { draft: true }).photos.length, 2);
    assert.deepEqual(topicsFromKb(doc("APPROVED")).map((t) => t.title), ["Offers"]);
  });
});

describe("pinFromNap", () => {
  it("reads the pin, name and address from a table or a list", () => {
    const pin = { latitude: 30.2175963, longitude: 71.4707967, name: "Hotel Test", address: "77A, A Block, Multan" };
    assert.deepEqual(pinFromNap("| Field | Value |\n|---|---|\n| **Name** | Hotel Test |\n| **Address** | 77A, A Block, Multan |\n| Address — structured | Street |\n| Map pin | 30.2175963, 71.4707967 · Place ID x |"), pin);
    assert.deepEqual(pinFromNap("- **Name:** Hotel Test\n- **Address:** 77A, A Block, Multan\n\nGoogle IDs:\n- Map pin: 30.2175963, 71.4707967"), pin);
    assert.equal(pinFromNap("| Name | Hotel Test |\n| Coordinates | 30.2175963, 71.4707967 |"), undefined);
    assert.equal(pinFromNap("| Name | A |\n| Address | B |\n| Coordinates | to confirm |"), undefined);
    assert.equal(pinFromNap(null), undefined);
  });
});
