import assert from "node:assert/strict";
import { test } from "node:test";
import { monthToLoad, plannerWindow } from "./planner-window";

const NOW = new Date("2026-12-16T08:00:00Z");

test("the current month with a week either side", () => {
  assert.deepEqual(plannerWindow(undefined, NOW), { month: "2026-12", from: "2026-11-24", to: "2027-01-07" });
  assert.deepEqual(plannerWindow("2028-02", NOW), { month: "2028-02", from: "2028-01-25", to: "2028-03-07" });
});

test("a month that can't be read means the current one", () => {
  for (const bad of ["2026-13", "2026-00", "abc", "", "2026-1", ["2026-01"], null]) assert.equal(plannerWindow(bad, NOW).month, "2026-12");
});

test("moving inside the loaded days asks for nothing", () => {
  const w = plannerWindow("2026-12");
  assert.equal(monthToLoad(w, "2026-12-01", "2026-12-31"), null);
  assert.equal(monthToLoad(w, "2026-11-24", "2026-11-30"), null);
  assert.equal(monthToLoad(w, "2026-12-31", "2027-01-06"), null);
});

test("moving past the edge asks for the month it starts in", () => {
  const w = plannerWindow("2026-12");
  assert.equal(monthToLoad(w, "2026-11-23", "2026-11-29"), "2026-11");
  assert.equal(monthToLoad(w, "2027-01-02", "2027-01-08"), "2027-01");
  assert.equal(monthToLoad(w, "2027-03-01", "2027-03-31"), "2027-03");
});

test("the month asked for always covers the days shown, so it never asks twice", () => {
  for (let i = 0; i < 800; i++) {
    const at = (n: number) => new Date(Date.UTC(2026, 0, 1 + i + n)).toISOString().slice(0, 10);
    assert.equal(monthToLoad(plannerWindow(at(0).slice(0, 7)), at(0), at(6)), null);
  }
});
