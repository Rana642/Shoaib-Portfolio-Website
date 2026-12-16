import assert from "node:assert/strict";
import { test } from "node:test";
import { redirect } from "next/navigation";
import { NO_ANSWER, orNoAnswer } from "./no-answer";

test("an answer passes through, errors included", async () => {
  assert.deepEqual(await orNoAnswer(async () => ({ ok: true })), { ok: true });
  assert.deepEqual(await orNoAnswer(async () => ({ error: "Not yours." })), { error: "Not yours." });
});

test("a lost reply becomes a message", async () => {
  const lost = async () => { throw new Error("An unexpected response was received from the server."); };
  assert.deepEqual(await orNoAnswer(lost), { error: NO_ANSWER });
  assert.deepEqual(await orNoAnswer(lost, "Try again."), { error: "Try again." });
});

test("a redirect is not swallowed", async () => {
  await assert.rejects(orNoAnswer(async () => redirect("/portal/login")), /NEXT_REDIRECT/);
});
