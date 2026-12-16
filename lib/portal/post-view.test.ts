import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ScheduledPost } from "@/lib/dashboard/types";
import { clientPostView, settledResults, wentOutEverywhere } from "./post-view";

const entry = (platform: string, ok: boolean, extra = {}) => ({ platform, label: "Hotel", external_id: `${platform}-1`, ok, ...(ok ? { post_id: "p" } : { error: "Meta said no" }), ...extra });
const post = (over: Partial<ScheduledPost>) => ({ id: "x", status: "posted", result: null, uploaded_by_email: null, review_note: null, ...over }) as ScheduledPost;

describe("settledResults", () => {
  it("lets a later success replace the failure, and never the other way round", () => {
    const retried = { platforms: [entry("facebook", false), entry("instagram", true), entry("facebook", true)] };
    assert.deepEqual(settledResults(retried).map((r) => [r.platform, r.ok]), [["facebook", true], ["instagram", true]]);
    assert.equal(settledResults({ platforms: [entry("facebook", true), entry("facebook", false)] })[0].ok, true);
  });

  it("keeps two accounts on one platform apart", () => {
    const two = { platforms: [entry("facebook", true), entry("facebook", false, { external_id: "facebook-2" })] };
    assert.equal(settledResults(two).length, 2);
    assert.equal(wentOutEverywhere(two), false);
  });

  it("treats a missing or odd result as nothing sent", () => {
    for (const result of [null, {}, { error: "crashed" }, { platforms: "?" }]) assert.equal(wentOutEverywhere(result), false);
  });
});

describe("clientPostView", () => {
  it("shows a partly failed post as posted, without the failures or their errors", () => {
    const view = clientPostView(post({ status: "failed", result: { platforms: [entry("instagram", false), entry("linkedin", true)] } }))!;
    assert.equal(view.status, "posted");
    assert.deepEqual((view.result!.platforms as { platform: string }[]).map((r) => r.platform), ["linkedin"]);
    assert.ok(!JSON.stringify(view).includes("Meta said no"));
  });

  it("hides a post that reached nowhere", () => {
    assert.equal(clientPostView(post({ status: "failed", result: { platforms: [entry("facebook", false)] } })), null);
    assert.equal(clientPostView(post({ status: "failed", result: { error: "crashed" } })), null);
  });

  it("drops an old error from a post whose retry worked", () => {
    const view = clientPostView(post({ result: { platforms: [entry("facebook", false), entry("facebook", true)] } }))!;
    assert.ok(!JSON.stringify(view).includes("Meta said no"));
  });

  it("shows Shoaib's own held post as being prepared, and the client's own as needing changes", () => {
    const mine = clientPostView(post({ status: "needs_changes", review_note: "wrong logo" }))!;
    assert.deepEqual([mine.status, mine.review_note], ["pending_caption", null]);
    const theirs = clientPostView(post({ status: "needs_changes", review_note: "wrong logo", uploaded_by_email: "a@b.c" }))!;
    assert.deepEqual([theirs.status, theirs.review_note], ["needs_changes", "wrong logo"]);
  });

  it("leaves an upcoming post as it is", () => {
    const p = post({ status: "scheduled" });
    assert.equal(clientPostView(p), p);
  });
});
