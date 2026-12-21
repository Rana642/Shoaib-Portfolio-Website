import assert from "node:assert/strict";
import { test } from "node:test";
import { cameFromLogin, isPortalFbState, mayReplaceToken, newPortalFbState, portalFbStateMatches } from "./facebook-state";

const RANDOM = "0123456789abcdef0123456789abcdef";
const info = (userId: string | null, valid = true, scopes = ["pages_show_list"]) => ({ userId, valid, scopes });

test("only the browser that started the sign-in may finish it", () => {
  const { state, cookie } = newPortalFbState(RANDOM);
  assert.ok(isPortalFbState(state));
  assert.equal(portalFbStateMatches(state, cookie), true);
  assert.equal(portalFbStateMatches(state, undefined), false);
  assert.equal(portalFbStateMatches(state, "f".repeat(32)), false);
  assert.equal(portalFbStateMatches("pfb:", ""), false);
  assert.equal(portalFbStateMatches(null, cookie), false);
});

test("the dashboard's states are not the portal's", () => {
  for (const s of ["slot1", "slot2", "", null]) assert.equal(isPortalFbState(s), false);
});

test("a new login replaces its own token or a dead one, never a working one", () => {
  assert.equal(mayReplaceToken(info("client"), "client"), true);
  assert.equal(mayReplaceToken(info("agency"), "client"), false);
  assert.equal(mayReplaceToken(info("agency", false), "client"), true);
  assert.equal(mayReplaceToken(info("agency", true, []), "client"), true);
  assert.equal(mayReplaceToken(null, "client"), false);
});

test("removing a login finds only the tokens it gave", () => {
  const login = { fbUserId: "client", name: "Client" };
  assert.equal(cameFromLogin(info("client"), null, login), true);
  assert.equal(cameFromLogin(info("agency"), "Client", login), false);
  assert.equal(cameFromLogin(null, "Client", login), true);
  assert.equal(cameFromLogin(null, null, login), false);
});
