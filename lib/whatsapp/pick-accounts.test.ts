import { test } from "node:test";
import assert from "node:assert/strict";
import { pickAccounts } from "./pick-accounts";

const accounts = [
  { id: "abs", display_phone: "+92 311 6796858" },
  { id: "elegant", display_phone: "+92 317 3330998" },
  { id: "none", display_phone: null },
];
const ids = (n?: string) => pickAccounts(accounts, n).map((a) => a.id);

test("no number: every connected account", () => {
  assert.deepEqual(ids(), ["abs", "elegant", "none"]);
  assert.deepEqual(ids(""), ["abs", "elegant", "none"]);
});

test("last digits pick one account", () => {
  assert.deepEqual(ids("0998"), ["elegant"]);
  assert.deepEqual(ids("6858"), ["abs"]);
});

test("a full local or international number works", () => {
  assert.deepEqual(ids("03173330998"), ["elegant"]);
  assert.deepEqual(ids("+92 311 6796858"), ["abs"]);
});

test("no match gives nothing, never a guess", () => {
  assert.deepEqual(ids("1234"), []);
});
