import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { remember } from "./cache";

const world = (keep?: (v: string) => boolean) => {
  const w = { now: 0, loads: 0, next: "a", fail: false };
  const get = remember<string>({ freshMs: 10, staleMs: 100, keep, now: () => w.now });
  return { w, get: () => get("k", async () => { w.loads += 1; if (w.fail) throw new Error("down"); return w.next; }) };
};
const settle = () => new Promise((r) => setTimeout(r));

describe("remember", () => {
  it("loads once while fresh, also for guests at the same moment", async () => {
    const { w, get } = world();
    assert.deepEqual(await Promise.all([get(), get()]), ["a", "a"]);
    await get();
    assert.equal(w.loads, 1);
  });

  it("answers at once with the old value and gets a new one for the next guest; too old is loaded now", async () => {
    const { w, get } = world();
    await get();
    Object.assign(w, { now: 50, next: "b" });
    assert.equal(await get(), "a");
    await settle();
    assert.equal(await get(), "b");
    Object.assign(w, { now: 500, next: "c" });
    assert.equal(await get(), "c");
  });

  it("does not remember a failure, and keeps the old value through one", async () => {
    const { w, get } = world((v) => v !== "bad");
    w.fail = true;
    await assert.rejects(get());
    Object.assign(w, { fail: false, next: "bad" });
    assert.equal(await get(), "bad");
    w.next = "a";
    assert.equal(await get(), "a");
    Object.assign(w, { now: 50, fail: true });
    assert.equal(await get(), "a");
    await settle();
    assert.equal(await get(), "a");
    w.now = 500;
    await assert.rejects(get());
  });
});
