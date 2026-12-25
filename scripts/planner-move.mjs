#!/usr/bin/env node
// Moves one business from this planner to Socially Snap's. One-time: delete it once every business has moved.
//   node --env-file=.env.local scripts/planner-move.mjs list
//   node --env-file=.env.local scripts/planner-move.mjs stop <project id> [--write]
//   node --env-file=.env.local scripts/planner-move.mjs export <project id> <new folder>
//   node --env-file=.env.local scripts/planner-move.mjs undo <project id> [--write]
// Order: stop, export, then import-business.ts in the Socially Snap repo. Without --write, stop and
// undo only count. Never undo a business that was already imported there: both planners would post.
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";

const [command, projectId, ...rest] = process.argv.slice(2);
const write = rest.includes("--write");
const folder = rest.find((value) => !value.startsWith("--"));
const env = (name) => process.env[name] || fail(`${name} is not set. Run with --env-file=.env.local.`);
const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const base = env("NEXT_PUBLIC_SUPABASE_URL");
const key = env("SUPABASE_SERVICE_ROLE_KEY");
const KEEP_DAYS = 90;
// Held until then, so an edit or a new caption here can't send a stopped post after all.
const STOPPED_UNTIL = "2099-01-01T00:00:00Z";
// Once Facebook's copy is out, lib/social-verify.ts deletes the file, which the export still needs.
const QUIET_MS = 3_600_000;
const NOTE = "Moved to Socially Snap. Change this post there.";

async function api(path, init = {}) {
  const res = await fetch(`${base}/rest/v1/${path}`, { ...init, headers: { apikey: key, authorization: `Bearer ${key}`, "content-type": "application/json", ...init.headers } });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error(`${path.split("?")[0]}: ${res.status} ${body?.code ?? ""}`), { code: body?.code });
  return body;
}
async function rows(table, query) {
  const all = [];
  for (;;) {
    const page = await api(`${table}?${query}&order=id&limit=1000&offset=${all.length}`);
    all.push(...page);
    if (page.length < 1000) return all;
  }
}

const WAITING = ["pending_caption", "needs_changes", "scheduled"];
const postsOf = (project) => rows("scheduled_posts", `select=*&project_id=eq.${project}`);
const heldByFacebook = (post) => (post.result?.native ?? []).some((r) => r.ok);
// A Reel Instagram is still processing: this planner has to finish it.
const underway = (post) => Object.keys(post.result?.pending ?? {}).length > 0 || (!post.result?.moved && post.claimed_until && new Date(post.claimed_until) > new Date());
// False again if someone brought a stopped post back to life here.
const stopped = (post) => Boolean(post.result?.moved) && ["needs_changes", "posted", "failed"].includes(post.status);
const active = (post) => WAITING.includes(post.status) && !stopped(post);
const driveFolders = (project) => api(`story_drive_sources?select=project_id&project_id=eq.${project}`);
// Stories from a Drive folder stay here: the folder would queue a stopped one again.
const staysHere = (post) => WAITING.includes(post.status) && post.post_type === "story" && Boolean(post.drive_file_id);

async function project() {
  if (!/^[0-9a-f-]{36}$/.test(projectId ?? "")) fail("Give the project's id (see: list).");
  const [row] = await api(`client_projects?select=*&id=eq.${projectId}`);
  return row ?? fail("There is no project with this id.");
}

const save = (post, values) =>
  api(`scheduled_posts?id=eq.${post.id}&status=eq.${post.status}&or=(claimed_until.is.null,claimed_until.lt.${new Date().toISOString()},claimed_until.eq.${STOPPED_UNTIL})`, {
    method: "PATCH",
    headers: { prefer: "return=representation" },
    body: JSON.stringify(values),
  }).then((changed) => changed.length === 1);

async function stop() {
  const { name } = await project();
  const [all, drive] = await Promise.all([postsOf(projectId), driveFolders(projectId)]);
  const open = all.filter((post) => active(post) && !(drive.length && staysHere(post)));
  const now = open.filter((post) => !underway(post));
  console.log(`${name}: ${now.length} posts to stop, ${now.filter(heldByFacebook).length} of them already with Facebook (it still sends those). Underway, left alone: ${open.length - now.length}.`);
  if (drive.length) console.log("Its Stories from the Drive folder stay here and go on until the folder is disconnected.");
  const soon = now.filter((post) => post.status === "scheduled" && Math.abs(new Date(post.scheduled_at) - Date.now()) < QUIET_MS).map((post) => post.scheduled_at).sort();
  if (soon.length) return console.log(`Nothing was changed: ${soon.length} posts are due within an hour of now, the last at ${soon.at(-1)}. Stop the business when it has an hour without posts.`);
  if (!write) return console.log("Nothing was changed. Add --write to stop them.");
  let done = 0;
  for (const post of now) {
    const { status, posted_at, review_note, review_flagged_at } = post;
    const result = { ...post.result, moved: { at: new Date().toISOString(), from: { status, posted_at, review_note, review_flagged_at } } };
    // "posted" keeps lib/social-verify.ts checking that Facebook really published its copy.
    const values = heldByFacebook(post) ? { status: "posted", posted_at: post.scheduled_at } : { status: "needs_changes", review_note: NOTE, review_flagged_at: new Date().toISOString(), claimed_until: STOPPED_UNTIL };
    if (await save(post, { ...values, result })) done++;
  }
  console.log(`Stopped ${done}. ${open.length - done ? `${open.length - done} are still active: run this again in a few minutes.` : "Now export, before its next post is due."}`);
}

async function undo() {
  const { name } = await project();
  const moved = (await postsOf(projectId)).filter((post) => post.result?.moved);
  // One whose time has passed would go out at once, so it stays stopped.
  const ahead = moved.filter((post) => !post.scheduled_at || new Date(post.scheduled_at) > new Date());
  console.log(`${name}: ${ahead.length} posts to bring back, ${moved.length - ahead.length} whose time has passed stay as they are.`);
  if (!write) return console.log("Nothing was changed. Add --write to bring them back. Don't, if the business was imported into Socially Snap.");
  let done = 0;
  for (const post of ahead) {
    const { moved: mark, ...before } = post.result;
    if (await save(post, { ...mark.from, claimed_until: null, result: Object.keys(before).length ? before : null })) done++;
  }
  console.log(`Brought back ${done} of ${ahead.length}.`);
}

const FIELDS = ["id", "created_at", "media_key", "cover_key", "original_filename", "caption", "scheduled_at", "posted_at", "status", "post_type", "video_title", "video_privacy", "target_platforms", "time_manual", "review_note", "review_flagged_at", "client_note", "story_of_post_id", "media_md5", "media_phash", "media_seconds", "drive_file_id"];

async function exportBusiness() {
  const row = await project();
  if (!folder) fail("Give a new, empty folder for the export.");
  // It holds a client's posts and files, which must never be committed.
  for (let at = resolve(folder); ; at = dirname(at)) {
    if (existsSync(join(at, ".git"))) fail("Give a folder outside every git repo.");
    if (at === dirname(at)) break;
  }
  await mkdir(join(folder, "files"), { recursive: true });
  if ((await readdir(folder)).length > 1 || (await readdir(join(folder, "files"))).length) fail("The folder isn't empty.");

  const cutoff = new Date(Date.now() - KEEP_DAYS * 86_400_000);
  const [all, drive] = await Promise.all([postsOf(projectId), driveFolders(projectId)]);
  const posts = all
    .filter((post) => !(drive.length && staysHere(post)))
    // A post that never went out comes along however old it is.
    .filter((post) => post.result?.moved || WAITING.includes(post.status) || new Date(post.posted_at ?? post.scheduled_at ?? post.created_at) >= cutoff)
    .map((post) => {
      const { moved, platforms, native, live, gbp, error } = post.result ?? {};
      const result = platforms || native || live || gbp || error ? { platforms, native, live, gbp, error } : null;
      return { ...Object.fromEntries(FIELDS.map((field) => [field, post[field] ?? null])), ...(stopped(post) ? moved.from : {}), time_manual: Boolean(post.time_manual), result, stopped: stopped(post) };
    });
  const unstopped = posts.filter((post) => WAITING.includes(post.status) && !post.stopped).length;
  if (unstopped) console.log(`Warning: ${unstopped} posts are still active here, so the import will refuse this export. Run stop first.`);

  const [accounts, google, notes] = await Promise.all([
    rows("client_social_accounts", `select=id,platform&is_active=eq.true&project_id=eq.${projectId}`),
    rows("gbp_connections", `select=id&project_id=eq.${projectId}`),
    rows("portal_notes", `select=id,title,content,kind,priority,color,note_date,tags,project_ids,completed_at,created_at&client_id=eq.${row.client_id}`).catch((error) => {
      // The notes table was never created here.
      if (error.code === "PGRST205") return [];
      throw error;
    }),
  ]);

  const s3 = new S3Client({ region: process.env.S3_REGION || "auto", endpoint: env("S3_ENDPOINT"), forcePathStyle: true, credentials: { accessKeyId: env("S3_ACCESS_KEY_ID"), secretAccessKey: env("S3_SECRET_ACCESS_KEY") } });
  const wanted = [...new Set(posts.flatMap((post) => (post.status === "posted" ? [`thumbs/${post.id}.jpg`] : [post.media_key, post.cover_key].filter(Boolean))))];
  const files = {};
  const missing = [];
  for (let at = 0; at < wanted.length; at += 6) {
    await Promise.all(
      wanted.slice(at, at + 6).map(async (name, i) => {
        const file = `${at + i + 1}.${(/\.([a-z0-9]{1,5})$/i.exec(name)?.[1] ?? "bin").toLowerCase()}`;
        const path = join(folder, "files", file);
        try {
          const { Body } = await s3.send(new GetObjectCommand({ Bucket: env("S3_BUCKET"), Key: name }));
          await pipeline(Body, createWriteStream(path));
          files[name] = file;
        } catch (error) {
          await rm(path, { force: true });
          if (error.name !== "NoSuchKey") throw error;
          missing.push(name);
        }
      }),
    );
  }

  const { id, name, city, posting_instructions, sort_order } = row;
  const connected = [...new Set([...accounts.map((account) => account.platform), ...(google.length ? ["google_business"] : [])])];
  // Written last: a folder without it is an export that didn't finish.
  await writeFile(join(folder, "bundle.json"), JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), business: { id, name, city: city ?? null, posting_instructions: posting_instructions ?? null, sort_order: sort_order ?? 0 }, connected, notes: notes.filter((note) => !note.project_ids.length || note.project_ids.includes(id)), posts, files }));
  const lost = posts.filter((post) => post.status !== "posted" && missing.includes(post.media_key)).length;
  console.log(`${name}: ${posts.length} posts and ${Object.keys(files).length} files exported. Unsent posts whose file is gone: ${lost}. Sent posts without a small picture: ${missing.filter((item) => item.startsWith("thumbs/")).length}.`);
}

async function list() {
  const [projects, posts] = await Promise.all([rows("client_projects", "select=id,name"), rows("scheduled_posts", "select=id,project_id,status,result")]);
  for (const { id, name } of projects) {
    const mine = posts.filter((post) => post.project_id === id);
    if (!mine.length) continue;
    const moved = mine.filter((post) => post.result?.moved).length;
    console.log(`${id}  ${name}: ${mine.filter(active).length} waiting, ${mine.length} in all${moved ? `, ${moved} moved` : ""}`);
  }
}

const run = { list, stop, undo, export: exportBusiness }[command];
if (!run) fail("Use: list, stop, export or undo.");
await run().catch((error) => fail(`Stopped: ${error.message}`));
