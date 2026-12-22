import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { bookingFormJson, findForm, FORM_NAME, FORM_SCREEN, formData, formSummary, readForm } from "./form";

const NOW = new Date("2026-12-22T11:00:00Z");
const filled = (over: object = {}) => JSON.stringify({ form: FORM_NAME, flow_token: "booking", stay: { "start-date": "2026-12-25", "end-date": "2026-12-27" }, adults: "2", children: "1", name: "Ali Khan", email: "", ...over });

describe("the booking form", () => {
  it("is opened with exactly the data its screen declares", () => {
    const [screen] = bookingFormJson().screens;
    assert.equal(screen.id, FORM_SCREEN);
    const data = formData({}, NOW);
    assert.deepEqual(Object.keys(data).sort(), Object.keys(screen.data).sort());
    assert.deepEqual([data.min_date, data.max_date], ["2026-12-22", "2027-12-22"]);
    assert.deepEqual([formData({ adults: 3, guestName: "Ali" }, NOW).adults, formData({ adults: 3, guestName: "Ali" }, NOW).name], ["3", "Ali"]);
  });

  it("reads the answers", () => {
    assert.deepEqual(readForm(filled(), NOW), { checkIn: "2026-12-25", nights: 2, adults: 2, children: 1, guestName: "Ali Khan" });
    assert.equal(readForm(filled({ email: "Ali@Example.com" }), NOW)?.guestEmail, "ali@example.com");
  });

  it("refuses answers that can't be right, another form and rubbish", () => {
    const stay = (a: string, b: string) => ({ stay: { "start-date": a, "end-date": b } });
    for (const bad of [filled(stay("2026-12-20", "2026-12-27")), filled(stay("2026-12-25", "2026-12-25")), filled(stay("2026-12-25", "2027-03-01")), filled({ adults: "0" }), filled({ children: "x" }), filled({ name: "1" }), filled({ form: "other" }), "{", null, undefined, "null"]) assert.equal(readForm(bad, NOW), null, String(bad));
  });

  it("is found by name: a draft only for a test, the published one first", () => {
    const list = { data: [{ id: "1", name: "other", status: "PUBLISHED" }, { id: "2", name: FORM_NAME, status: "DRAFT" }] };
    assert.deepEqual(findForm(list, true), { id: "2", draft: true });
    assert.equal(findForm(list, false), null);
    list.data.push({ id: "3", name: FORM_NAME, status: "PUBLISHED" });
    assert.deepEqual(findForm(list, true), { id: "3", draft: false });
    assert.equal(findForm({ error: "x" }, true), null);
  });

  it("is one readable line in the inbox", () => {
    assert.equal(formSummary(filled({ email: "a@b.co" })), "Booking form: 2026-12-25 to 2026-12-27, 2 adults, 1 children, Ali Khan, a@b.co");
    assert.equal(formSummary('{"form":"other"}'), null);
  });
});
