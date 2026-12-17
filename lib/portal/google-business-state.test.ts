import assert from "node:assert/strict";
import { test } from "node:test";
import { isPortalGbpState, newPortalGbpState, projectFromState, refuseTakeover } from "./google-business-state";

const RANDOM = "0123456789abcdef0123456789abcdef";
const PROJECT = "9dfbe25c-42ca-4618-991f-f583352801dc";

test("the sign-in comes back to the project it started from", () => {
  const { state, cookie } = newPortalGbpState(RANDOM, PROJECT);
  assert.ok(isPortalGbpState(state));
  assert.equal(projectFromState(state, cookie), PROJECT);
});

test("a state from another browser, or none, is refused", () => {
  const { state, cookie } = newPortalGbpState(RANDOM, PROJECT);
  assert.equal(projectFromState(state, undefined), null);
  assert.equal(projectFromState(state, newPortalGbpState("f".repeat(32), PROJECT).cookie), null);
  assert.equal(projectFromState("pgbp:", cookie), null);
  assert.equal(projectFromState("pgbp:", `.${PROJECT}`), null);
  assert.equal(projectFromState(null, cookie), null);
});

test("the dashboard's, YouTube's and backup's states are not the portal's", () => {
  for (const s of [PROJECT, `yt:${PROJECT}`, "bk:x", "", null]) assert.equal(isPortalGbpState(s), false);
});

test("a login may only take over a project whose location it manages", () => {
  const hotel = { name: "locations/1", title: "Hotel" };
  assert.equal(refuseTakeover(null, [{ name: "locations/2" }]), null);
  assert.equal(refuseTakeover(hotel, [{ name: "locations/2" }, { name: "locations/1" }]), null);
  assert.match(refuseTakeover(hotel, [{ name: "locations/2" }])!, /Hotel/);
  assert.match(refuseTakeover(null, [])!, /doesn't manage any/);
});
