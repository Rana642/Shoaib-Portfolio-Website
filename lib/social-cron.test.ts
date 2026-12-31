import assert from "node:assert/strict";
import { before, beforeEach, mock, test } from "node:test";
import type { ScheduledPost } from "./dashboard/types";
import type { PlatformPostResult } from "./social-post";

/**
 * Runs the real cron route, claim and publish code against an in-memory
 * database and made-up platforms, minute by minute. Nothing leaves this process.
 */

type Row = Record<string, unknown>;
const tables: Record<string, Row[]> = {};
let failOwnStoryLookup = false;
const at = (row: Row, path: string) => path.split("->").reduce<unknown>((v, k) => (v as Row | null | undefined)?.[k], row);

function from(table: string) {
  const rows = (tables[table] ??= []);
  const tests: ((r: Row) => boolean)[] = [];
  let act = (hit: Row[]): Row[] => hit;
  let one = false;
  let ownStory = false;
  const where = (f: (r: Row) => boolean) => (tests.push(f), q);
  const time = (v: unknown) => Date.parse(String(v));
  const q = {
    select: () => q,
    order: () => q,
    limit: () => q,
    eq: (k: string, v: unknown) => where((r) => r[k] === v),
    neq: (k: string, v: unknown) => where((r) => r[k] !== v),
    in: (k: string, v: unknown[]) => where((r) => v.includes(r[k])),
    is: (k: string) => ((ownStory = true), where((r) => r[k] == null)),
    not: (k: string) => where((r) => at(r, k) != null),
    lte: (k: string, v: string) => where((r) => time(r[k]) <= time(v)),
    lt: (k: string, v: string) => where((r) => time(r[k]) < time(v)),
    gte: (k: string, v: string) => where((r) => time(r[k]) >= time(v)),
    or: (text: string) => where((r) => r.claimed_until == null || time(r.claimed_until) < time(text.split("claimed_until.lt.")[1])),
    update: (patch: Row) => ((act = (hit) => (hit.forEach((r) => Object.assign(r, patch)), hit)), q),
    delete: () => ((act = (hit) => (hit.forEach((r) => rows.splice(rows.indexOf(r), 1)), hit)), q),
    insert: async (row: Row) => (rows.push({ id: `new-${rows.length}`, ...row }), { data: null, error: null }),
    upsert: async (row: Row) => {
      const old = rows.find((r) => r.key === row.key);
      if (old) Object.assign(old, row);
      else rows.push(row);
      return { data: null, error: null };
    },
    maybeSingle: () => ((one = true), q),
    then: (done: (v: unknown) => void) => {
      if (ownStory && failOwnStoryLookup) return done({ data: null, error: { message: "down" } });
      const hit = act(rows.filter((r) => tests.every((f) => f(r)))).map((r) => structuredClone(r));
      done({ data: one ? (hit[0] ?? null) : hit, error: null });
    },
  };
  return q;
}

const sent: { id: string; time: string }[] = [];
let platform: (key: string) => Partial<PlatformPostResult> = () => ({});
const calls: Record<string, number> = {};
const job = (name: string) => async () => ((calls[name] = (calls[name] ?? 0) + 1), 0);
let googleWaits = false;

const stub = (path: string, exports: Record<string, unknown>) => mock.module(new URL(path, import.meta.url).href, { namedExports: exports });
const advance = (ms: number) => mock.timers.setTime(Date.now() + ms);

stub("./dashboard/db.ts", { db: { from } });
stub("./cron-auth.ts", { isCronRequest: async () => true });
stub("./social-instagram-login.ts", { refreshExpiringInstagramLogins: job("logins") });
stub("./story-drive.ts", { syncDueStoryFolders: job("drive") });
stub("./story-watchdog.ts", { watchDriveStories: job("watchdog") });
stub("./upload-digest.ts", { sendUploadReports: job("uploads") });
stub("./social-verify.ts", { verifyFacebookPosts: job("facebook") });
stub("./morning-report.ts", { sendMorningReport: job("morning") });
stub("./storage.ts", {
  presignDownload: async (k: string) => k,
  deleteObject: async () => undefined,
  copyObject: async () => undefined,
  fetchObject: async () => ({ buffer: Buffer.from("") }),
  headObject: async () => ({ contentType: "image/jpeg" }),
  uploadObject: async () => undefined,
});
stub("./post-thumbs.ts", { keepPostThumbnail: async () => undefined });
stub("./social-media-restore.ts", { restorePublishedMedia: async () => true });
stub("./social-facebook-media.ts", { mintFacebookMediaUrl: (k: string) => k });
stub("./social-instagram-media.ts", { mintInstagramMediaUrl: (k: string) => k });
stub("./resend.ts", { resend: { emails: { send: job("email") } }, isResendConfigured: true, fromEmail: "a", toEmail: "b" });
stub("./gbp.ts", {
  GBP_PLATFORM: "google_business",
  gbpPlannerLocation: async () => (googleWaits ? { title: "G", name: "g" } : null),
  isGbpPaceError: () => true,
  publishGbpPhotoPost: async () => {
    throw new Error("pace");
  },
});
stub("./social-post.ts", {
  // One publish takes 12 seconds.
  postToAllProjectAccounts: async (_p: string, _u: string, _c: string, key: string, handled: string[]) => {
    if (handled.includes("ig")) return [];
    sent.push({ id: key, time: new Date().toISOString().slice(11, 16) });
    advance(12_000);
    return [{ platform: "instagram", label: "IG", external_id: "ig", ok: true, post_id: "1", ...platform(key) }];
  },
});

// Waiting moves the clock on at once.
globalThis.setTimeout = ((fn: () => void, ms = 0) => (advance(ms), queueMicrotask(fn), 0)) as unknown as typeof setTimeout;
mock.timers.enable({ apis: ["Date"] });

let GET: (request: Request) => Promise<Response>;
let story: typeof import("./post-as-story");
before(async () => {
  ({ GET } = await import("../app/api/social/cron/route"));
  story = await import("./post-as-story");
});

const DAY = "2026-12-31T";
const add = (id: string, time: string, extra: Row = {}) => {
  const row: Row = { id, project_id: "p1", media_key: id, original_filename: id, caption: "c", status: "scheduled", scheduled_at: `${DAY}${time}:00Z`, post_type: "post", target_platforms: null, result: null, claimed_until: null, ...extra };
  (tables.scheduled_posts ??= []).push(row);
  return row;
};
async function runAt(time: string) {
  mock.timers.setTime(Date.parse(`${DAY}${time}:01Z`));
  return (await (await GET(new Request("http://localhost/"))).json()) as Row;
}
const timesOf = (id: string) => sent.filter((s) => s.id === id).map((s) => s.time);

beforeEach(() => {
  for (const k of Object.keys(tables)) delete tables[k];
  for (const k of Object.keys(calls)) delete calls[k];
  sent.length = 0;
  platform = () => ({});
  googleWaits = false;
  failOwnStoryLookup = false;
  mock.timers.setTime(Date.parse(`${DAY}00:00:00Z`));
});

test("a post set for 4:07 goes out at 4:07, once, and no 15-minute job runs", async () => {
  add("a", "04:07");
  await runAt("04:06");
  assert.deepEqual(sent, []);
  const reply = await runAt("04:07");
  await runAt("04:08");
  assert.deepEqual(timesOf("a"), ["04:07"]);
  assert.deepEqual(calls, {});
  assert.equal(reply.fullRun, false);
  for (const key of ["facebookChecked", "uploadReports", "morningReport"]) assert.ok(!(key in reply), key);
});

test("the checks and reports run on the quarter hour", async () => {
  const reply = await runAt("04:15");
  assert.equal(reply.fullRun, true);
  assert.deepEqual(Object.keys(calls).sort(), ["drive", "facebook", "logins", "morning", "uploads", "watchdog"]);
});

test("four posts at one minute in two projects are all out within 4 minutes, each once", async () => {
  for (const id of ["a", "b", "c", "d"]) add(id, "14:00", { project_id: id < "c" ? "p1" : "p2" });
  for (const t of ["14:00", "14:01", "14:02", "14:03"]) await runAt(t);
  assert.deepEqual(sent.map((s) => s.id).sort(), ["a", "b", "c", "d"]);
  assert.ok(tables.scheduled_posts.every((r) => r.status === "posted"));
});

test("two runs at the same moment never send a post twice", async () => {
  for (const id of ["a", "b", "c"]) add(id, "14:00");
  mock.timers.setTime(Date.parse(`${DAY}14:00:01Z`));
  await Promise.all([GET(new Request("http://localhost/")), GET(new Request("http://localhost/"))]);
  await runAt("14:01");
  assert.deepEqual(sent.map((s) => s.id).sort(), ["a", "b", "c"]);
});

test("a held post waits for a quarter hour, and its email goes out on the next one", async () => {
  platform = () => ({ ok: false, error: "Error validating access token" });
  const row = add("a", "04:07");
  await runAt("04:07");
  assert.ok((row.result as Row).held);
  assert.equal(calls.email, undefined);
  await runAt("04:15");
  assert.equal(calls.email, 1);
  // Its login is fixed: released, but still only on a quarter hour.
  platform = () => ({});
  ((row.result as Row).held as Row).next_try = `${DAY}04:20:00Z`;
  await runAt("04:21");
  assert.equal(sent.length, 1);
  await runAt("04:30");
  assert.equal(sent.length, 2);
  assert.equal(row.status, "posted");
});

test("a post waiting only for Google is left until the quarter hour", async () => {
  googleWaits = true;
  const row = add("a", "04:07");
  await runAt("04:07");
  assert.deepEqual(Object.keys(row.result as Row).sort(), ["live", "native"]);
  googleWaits = false;
  await runAt("04:10");
  assert.equal(row.status, "scheduled");
  await runAt("04:15");
  assert.equal(row.status, "posted");
  assert.deepEqual(timesOf("a"), ["04:07"]);
});

test("a Reel Instagram is processing is finished between quarter hours", async () => {
  const row = add("a", "04:07", { post_type: "reel" });
  platform = () => ({ ok: false, pending: { container_id: "x", since: new Date().toISOString() } });
  await runAt("04:07");
  platform = () => ({});
  await runAt("04:08"); // still locked by the first run
  await runAt("04:10");
  assert.equal(row.status, "posted");
  assert.deepEqual(timesOf("a"), ["04:07", "04:10"]);
});

test("Meta's limit pauses publishing for 15 minutes, across runs", async () => {
  platform = () => ({ usagePercent: 95 });
  add("a", "04:07");
  add("b", "04:07");
  assert.equal((await runAt("04:07")).backedOff, true);
  platform = () => ({});
  assert.ok((await runAt("04:08")).pausedUntil);
  await runAt("04:15");
  await runAt("04:22");
  assert.deepEqual(timesOf("b"), []);
  await runAt("04:23");
  assert.deepEqual(timesOf("b"), ["04:23"]);
});

test("a Pakistan day runs from 7 PM UTC", () => {
  assert.deepEqual(story.pktDayRange(Date.parse("2026-12-31T18:59:00Z")), { from: "2026-12-30T19:00:00.000Z", to: "2026-12-31T19:00:00.000Z" });
  assert.equal(story.pktDayRange(Date.parse("2026-12-31T19:00:00Z")).from, "2026-12-31T19:00:00.000Z");
});

test("a Story made from a post gives way to the project's own Story that day", async () => {
  const copy = () => add("copy", "05:00", { post_type: "story", story_of_post_id: "a" }) as unknown as ScheduledPost;
  const left = () => tables.scheduled_posts.some((r) => r.id === "copy");

  assert.equal(await story.ownStoryReplacesCopy(copy()), false); // none of our own: it goes out
  add("other", "10:00", { post_type: "story", project_id: "p2" });
  add("tomorrow", "19:30", { post_type: "story" }); // 00:30 the next day in Pakistan
  add("failed", "10:00", { post_type: "story", status: "failed" });
  assert.equal(await story.ownStoryReplacesCopy(tables.scheduled_posts[0] as unknown as ScheduledPost), false);

  failOwnStoryLookup = true;
  assert.equal(await story.ownStoryReplacesCopy(tables.scheduled_posts[0] as unknown as ScheduledPost), true);
  assert.ok(left()); // unsure: it waits, it isn't removed

  failOwnStoryLookup = false;
  add("own", "10:00", { post_type: "story" });
  assert.equal(await story.ownStoryReplacesCopy(tables.scheduled_posts[0] as unknown as ScheduledPost), true);
  assert.ok(!left());
});

test("automatic Stories are still off", async () => {
  assert.equal(await story.queueStoryCopy(add("a", "05:00") as unknown as ScheduledPost), "skipped");
  assert.equal(tables.scheduled_posts.length, 1);
});
