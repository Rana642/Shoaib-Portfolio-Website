import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readDetails } from "./details";

const NOW = new Date("2026-12-22T11:00:00Z"); // 22 Dec 2026, 16:00 in Pakistan

describe("readDetails", () => {
  it("reads a whole request from one message, in any order or with parts missing", () => {
    const cases: [string, object][] = [
      ["25 Dec, 2 nights, 2 adults, Ali Khan", { checkIn: "2026-12-25", nights: 2, adults: 2, guestName: "Ali Khan" }],
      ["Ali Khan\n25/12\n2 nights\n3 adults 1 child\nali@example.com", { checkIn: "2026-12-25", nights: 2, adults: 3, children: 1, guestName: "Ali Khan", guestEmail: "ali@example.com" }],
      ["25-27 Dec for 2 persons", { checkIn: "2026-12-25", nights: 2, adults: 2 }],
      ["Dec 25 to 27", { checkIn: "2026-12-25", nights: 2 }],
      ["from 30 Dec to 2 Jan, 4 log", { checkIn: "2026-12-30", nights: 3, adults: 4 }],
      ["2026-12-25 to 2026-12-28", { checkIn: "2026-12-25", nights: 3 }],
      ["kal 2 raat", { checkIn: "2026-12-23", nights: 2 }],
      ["day after tomorrow", { checkIn: "2026-12-24" }],
      ["my name is Sara Khan and I need a room tomorrow", { checkIn: "2026-12-23", guestName: "Sara Khan" }],
      ["25 dec 2 nights 2 adults Ali Khan", { checkIn: "2026-12-25", nights: 2, adults: 2, guestName: "Ali Khan" }],
      ["room on friday", { checkIn: "2026-12-25" }],
      ["next Tuesday 1 night", { checkIn: "2026-12-29", nights: 1 }],
      ["jumma ko 2 raat ke liye room chahiye", { checkIn: "2026-12-25", nights: 2 }],
      ["kal do raat teen log", { checkIn: "2026-12-23", nights: 2, adults: 3 }],
      ["tomorrow, me and my wife, not 2 nights but 4 nights", { checkIn: "2026-12-23", nights: 4, adults: 2 }],
      ["tomorrow just me", { checkIn: "2026-12-23", adults: 1 }],
      ["tomorrow, we are 3", { checkIn: "2026-12-23", adults: 3 }],
      ["5 Jan 2 nights", { checkIn: "2027-01-05", nights: 2 }],
      ["25 dec 3 nights", { checkIn: "2026-12-25", nights: 3 }],
    ];
    for (const [said, want] of cases) assert.deepEqual(readDetails(said, NOW), want, said);
  });

  it("a date that has just passed is not silently taken as next year", () => {
    assert.deepEqual(readDetails("6/12", NOW), { passed: { date: "2026-12-06", nextYear: "2027-12-06" } });
    assert.deepEqual(readDetails("31 Feb to 2 Mar", NOW), {});
    assert.deepEqual(readDetails("20/12/2025 to 27/12/2026", NOW), {});
    assert.deepEqual(readDetails("6 Dec 2027", NOW), { checkIn: "2027-12-06" });
  });

  it("a second date is the check-out once the check-in is known", () => {
    assert.deepEqual(readDetails("till 28 Dec", NOW, null, { checkIn: "2026-12-25" }), { nights: 3 });
    assert.deepEqual(readDetails("26 Dec", NOW, null, { checkIn: "2026-12-25" }), { checkIn: "2026-12-26" });
  });

  it("a bare number answers only the question that was asked", () => {
    assert.deepEqual(readDetails("3", NOW), {});
    assert.deepEqual(readDetails("3", NOW, "nights"), { nights: 3 });
    assert.deepEqual(readDetails("3", NOW, "guests"), { adults: 3 });
  });

  it("does not take sentences, amounts or ranges for names and dates", () => {
    for (const said of ["need room images", "ok thanks", "hello, is breakfast free", "2-3 nights possible?", "please, King Room", "31 Feb"]) {
      const d = readDetails(said, NOW);
      assert.equal(d.guestName, undefined, said);
      assert.equal(d.checkIn, undefined, said);
    }
  });

  it("nothing impossible is accepted", () => {
    assert.deepEqual(readDetails("45 nights 20 adults 9 children", NOW), {});
  });
});
