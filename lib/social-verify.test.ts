import assert from "node:assert/strict";
import { mock, test } from "node:test";

/** The Facebook check must not undo what the every-minute cron just saved. */

const fb = { platform: "facebook", label: "FB", external_id: "page", ok: true, post_id: "fb1", native: true };
const ig = { platform: "instagram", label: "IG", external_id: "ig", ok: true, post_id: "ig1" };
const old = new Date(Date.now() - 3600_000).toISOString();
const row = { id: "a", project_id: "p", status: "scheduled", post_type: "post", scheduled_at: old, original_filename: "a", caption: "c", media_key: "a", cover_key: null, claimed_until: null, result: { native: [fb] } as Record<string, unknown> };
let claimable = true;

const from = () => {
  let patch: Record<string, unknown> | null = null;
  let status: unknown;
  let one = false;
  const q: Record<string, unknown> = {};
  for (const k of ["select", "in", "gte", "lte", "order"]) q[k] = () => q;
  q.eq = (k: string, v: unknown) => ((k === "status" ? (status = v) : 0), q);
  q.update = (p: Record<string, unknown>) => ((patch = p), q);
  q.maybeSingle = () => ((one = true), q);
  q.then = (done: (v: unknown) => void) => {
    if (patch) Object.assign(row, patch);
    const copy = structuredClone(row);
    done({ data: one ? copy : status === "failed" ? [] : [copy], error: null });
  };
  return q;
};
const stub = (path: string, exports: Record<string, unknown>) => mock.module(new URL(path, import.meta.url).href, { namedExports: exports });
stub("./dashboard/db.ts", { db: { from } });
stub("./resend.ts", { resend: null, isResendConfigured: false, fromEmail: "", toEmail: "" });
stub("./social-accounts.ts", { decryptAccountToken: () => "t", listSocialAccountsForProject: async () => [{ platform: "facebook", external_id: "page" }] });
stub("./social-publish.ts", {
  claimPost: async () => {
    // A minute run finished the Instagram part after the check read its list.
    if (claimable) row.result = { native: [fb], live: [ig] };
    return claimable;
  },
});
stub("./social-fb.ts", { GRAPH_BASE: "http://graph.test", deleteFacebookPostStrict: null, postFacebookPhoto: null, publishFacebookReel: null });
stub("./social-facebook-media.ts", { mintFacebookMediaUrl: null });
stub("./social-media-restore.ts", { restorePublishedMedia: null });
stub("./scheduled-posts.ts", { deleteUploadsIfUnused: async () => undefined });
stub("./storage.ts", { headObject: null, presignDownload: null });
globalThis.fetch = (async () => Response.json({ id: "fb1", is_published: true })) as typeof fetch;

test("a post the cron is publishing right now is left alone, and nothing it saved is lost", async () => {
  const { verifyFacebookPosts } = await import("./social-verify");
  claimable = false;
  assert.equal(await verifyFacebookPosts(Date.now() + 10_000), 0);
  claimable = true;
  assert.equal(await verifyFacebookPosts(Date.now() + 10_000), 1);
  assert.deepEqual(row.result.live, [ig]);
  assert.ok((row.result.native as { verified_at?: string }[])[0].verified_at);
});
