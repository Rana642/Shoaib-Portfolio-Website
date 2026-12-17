import assert from "node:assert/strict";
import { test } from "node:test";
import { isLostPage, nextReloads } from "../lost-page";

test("a cut-off answer or an outdated tab is worth loading again", () => {
  for (const e of [
    { name: "TypeError", message: "network error" }, // Avenza's portal, 2026-12-17
    { name: "TypeError", message: "Failed to fetch" },
    { name: "TypeError", message: "Load failed" },
    { name: "Error", message: "Connection closed." },
    { name: "Error", message: "An unexpected response was received from the server." },
    { name: "ChunkLoadError", message: "Loading chunk 812 failed." },
    { name: "UnrecognizedActionError", message: 'Server Action "40ab" was not found on the server.' },
  ])
    assert.ok(isLostPage(e), e.message);
});

test("a real fault is shown, not reloaded", () => {
  assert.equal(isLostPage({ name: "TypeError", message: "Cannot read properties of undefined (reading 'map')" }), false);
  assert.equal(isLostPage({ name: "Error", message: "network error", digest: "2338144098" }), false);
});

test("at most two reloads in five minutes", () => {
  const first = nextReloads(null, 1_000_000)!;
  const second = nextReloads(JSON.stringify(first), 1_001_000)!;
  assert.deepEqual(second, [1_000_000, 1_001_000]);
  assert.equal(nextReloads(JSON.stringify(second), 1_002_000), null);
  assert.deepEqual(nextReloads(JSON.stringify(second), 1_400_000), [1_400_000]);
  assert.deepEqual(nextReloads("not json", 5), [5]);
});
