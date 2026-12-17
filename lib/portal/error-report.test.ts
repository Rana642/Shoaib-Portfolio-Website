import assert from "node:assert/strict";
import { test } from "node:test";
import { errorCode, memoryLimit, readBrowserReport, reportKey } from "./error-report";

const NOW = new Date("2026-12-17T07:30:15Z");

test("a server error keeps its digest as the code, so both records match", () => {
  assert.equal(errorCode("2338144098"), "2338144098");
  assert.equal(errorCode("2338144098@E394"), "2338144098");
});

test("a browser error gets its own code", () => {
  assert.equal(errorCode(undefined, () => "1a2c3d4e-ffff"), "B1A2C3D4");
  assert.match(errorCode(""), /^B[A-Z0-9]{7}$/);
});

test("the report never carries the address's query string", () => {
  const r = readBrowserReport({ code: "B1", path: "/portal/welcome?token=secret#x", message: "m" }, "u1", NOW);
  assert.equal(r?.path, "/portal/welcome");
  assert.ok(!JSON.stringify(r).includes("secret"));
});

test("odd reports are refused and long ones cut", () => {
  for (const bad of [null, "x", {}, { code: "../x", path: "/portal" }, { code: "B1", path: "/dashboard" }, { code: "B1", path: "/portalx" }]) assert.equal(readBrowserReport(bad, "u1"), null);
  const r = readBrowserReport({ code: "B1", path: "/portal", message: "m".repeat(9000), stack: "s".repeat(9000), browser: 5 }, "u1", NOW);
  assert.equal(r?.message.length, 1000);
  assert.equal(r?.stack?.length, 5000);
  assert.equal(r?.details.browser, "");
});

test("files sort by day and time", () => {
  assert.equal(reportKey({ at: NOW.toISOString(), code: "B1A2C3D", from: "browser" }), "portal-errors/2026-12-17/073015-B1A2C3D-browser.json");
});

test("the limit holds per key and opens again later", () => {
  const ok = memoryLimit(2, 1000);
  assert.deepEqual([ok("a", 0), ok("a", 1), ok("a", 2), ok("b", 2), ok("a", 1002)], [true, true, false, true, true]);
});
