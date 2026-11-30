import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { afterOf, hashWatchKey, newWatchKey, watchBearer } from "./wa-watch";

describe("wa-watch keys", () => {
  it("accepts only a well-formed watch key, and keeps only its hash", () => {
    const { key, hash } = newWatchKey();
    assert.equal(watchBearer(`Bearer ${key}`), key);
    assert.equal(hash, hashWatchKey(key));
    assert.equal(watchBearer(key), null);
    assert.equal(watchBearer("Bearer absbk_" + "A".repeat(43)), null, "a backup key is not a watch key");
    assert.equal(watchBearer(null), null);
  });
});

describe("afterOf", () => {
  const NOW = Date.UTC(2026, 10, 30, 12);
  it("uses the given time, but never more than 7 days back", () => {
    assert.equal(afterOf("2026-11-30T11:00:00.000Z", NOW), "2026-11-30T11:00:00.000Z");
    assert.equal(afterOf("2026-10-01T00:00:00Z", NOW), new Date(NOW - 7 * 86_400_000).toISOString());
  });
  it("falls back to the last 10 minutes", () => {
    assert.equal(afterOf(null, NOW), new Date(NOW - 600_000).toISOString());
    assert.equal(afterOf("not a date", NOW), new Date(NOW - 600_000).toISOString());
  });
});
