import "server-only";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/lib/dashboard/db";
import type { PortalFeature } from "@/lib/portal/features";
import { actorCan, actorLabel, actorSeesProject, canGoOut, NO_ACCOUNT, type PlannerActor } from "@/lib/portal/planner-access";
import { createScheduledPost, dateToScheduledAt, deleteScheduledPost, getScheduledPost, pktToScheduledAt, setCaptionAndSchedule } from "@/lib/scheduled-posts";
import { connectedPlatforms, loadStoredMedia, pickPlatforms } from "@/lib/planner-intake";
import { DuplicateMediaError, fingerprintBuffer } from "@/lib/media-fingerprint";
import { preflightPost } from "@/lib/post-preflight";
import { deleteObject, headObject, presignDownload } from "@/lib/storage";
import { postMediaUrls } from "@/lib/post-thumbs";
import { clientPostView } from "@/lib/portal/post-view";
import { changePostCaption, changePostTime, removePost, replacePostMedia } from "@/lib/planner-post-ops";
import { publishNow, type PublishNowResult } from "@/lib/social-publish-now";
import { markClientActivity, type ClientActivity } from "@/lib/upload-digest";
import { resend, isResendConfigured, fromEmail, toEmail } from "@/lib/resend";
import { plannerDayLabel, replaceFlaggedPostMedia } from "@/lib/post-review";
import type { Finding } from "@/lib/post-preflight-checks";
import type { PostType, ScheduledPost } from "@/lib/dashboard/types";

/**
 * The client's own Planner changes, shared by the portal's server actions and
 * the user MCP's "planner" group, so both run the same checks. Not a "use
 * server" file on purpose: these take the actor as an argument, which a
 * browser must never be able to supply.
 */

const UPCOMING = new Set(["pending_caption", "needs_changes", "scheduled"]);

function refresh() {
  revalidatePath("/portal/planner");
  revalidatePath("/portal/stories");
  revalidatePath("/portal");
  revalidatePath("/dashboard/social/planner");
}

/** One of the actor's own projects (of their client, within their reach). */
export async function actorProject(actor: PlannerActor, projectId: string): Promise<boolean> {
  if (!z.string().uuid().safeParse(projectId).success || !actorSeesProject(actor, projectId)) return false;
  const { data } = await db.from("client_projects").select("id").eq("id", projectId).eq("client_id", actor.clientId).maybeSingle();
  return Boolean(data);
}

async function actorPost(actor: PlannerActor, postId: string, feature: PortalFeature): Promise<{ post: ScheduledPost } | { error: string }> {
  if (!z.string().uuid().safeParse(postId).success) return { error: "Post not found." };
  if (!actorCan(actor, feature)) return { error: feature === "publish_posts" ? "Publishing isn't switched on for you." : feature === "uploads" ? "Uploading isn't switched on for you." : "Editing posts isn't switched on for you." };
  const post = await getScheduledPost(postId);
  if (!post || !(await actorProject(actor, post.project_id))) return { error: "Post not found." };
  return { post };
}

/** Without a connected account a scheduled post only fails at its time, and
 *  the portal hides failed posts, so the client would never hear of it. */
async function accountMissing(post: { project_id: string; post_type?: PostType | null; target_platforms?: string[] | null }): Promise<boolean> {
  return !canGoOut(post.post_type ?? "post", await connectedPlatforms(post.project_id), post.target_platforms ?? null);
}

/** A video goes out as a Reel, on the platforms its length fits, as on the dashboard. A picture needs none of this. */
async function reelFields(projectId: string, file: { key: string; name: string }) {
  const media = await loadStoredMedia(file.key, file.name);
  if (!media.video) throw new Error("That video couldn't be read. Send an MP4 or MOV file.");
  const { target, dropped } = pickPlatforms("reel", await connectedPlatforms(projectId), null, media.seconds);
  return {
    fields: { reel: { post_type: "reel" as const, cover_key: null }, target_platforms: target, fingerprint: await fingerprintBuffer(media.buffer, true, media.seconds) },
    leftOut: dropped.map((d): Finding => ({ code: "left-out", severity: "check", en: `Left out: ${d}`, ur: `Is platform par nahi jayegi: ${d}` })),
  };
}

/** For the activity report. An upload or fix waiting to be reported is kept, so it isn't lost. */
async function note(post: ScheduledPost, actor: PlannerActor, kind: ClientActivity["kind"], what: string) {
  const current = (post as ScheduledPost & { client_activity?: ClientActivity | null }).client_activity;
  if (current && (current.kind === "upload" || current.kind === "fix")) return;
  await markClientActivity([post.id], { at: new Date().toISOString(), by: actorLabel(actor), kind, note: what });
}

const ownKey = (projectId: string, key: string) => key.startsWith(`social/${projectId}/`) && !key.includes("..");

// ── See the planner ──────────────────────────────────────────────────

export type ListedPost = ScheduledPost & { imageUrl: string | null };

/**
 * A project's planner as the portal shows it: "See the content planner" shows
 * everything but posts that failed everywhere; "Upload graphics" alone shows
 * only the client's own uploads. A post Shoaib held back reads as "being prepared".
 */
export async function listPosts(actor: PlannerActor, projectId: string, range: { from?: string; to?: string } = {}): Promise<ListedPost[] | { error: string }> {
  const canView = actorCan(actor, "planner");
  if (!canView && !actorCan(actor, "uploads")) return { error: "The planner isn't switched on for you." };
  if (!(await actorProject(actor, projectId))) return { error: "That business isn't one of yours." };
  let query = db.from("scheduled_posts").select("*").eq("project_id", projectId).order("scheduled_at", { ascending: true }).limit(200);
  // Whole days in Pakistan time.
  if (range.from) query = query.gte("scheduled_at", pktToScheduledAt(range.from, "00:00"));
  if (range.to) query = query.lte("scheduled_at", pktToScheduledAt(range.to, "23:59"));
  const { data, error } = await query;
  if (error) return { error: error.message };
  const posts = ((data ?? []) as ScheduledPost[])
    .filter((p) => canView || p.uploaded_by_email)
    .map(clientPostView)
    .filter((p) => p !== null);
  return Promise.all(posts.map(async (p) => ({ ...p, imageUrl: (await postMediaUrls(p, 600)).imageUrl })));
}

// ── Edit posts / Publish now ─────────────────────────────────────────

export async function updateCaption(actor: PlannerActor, postId: string, caption: string): Promise<{ ok: true; findings: Finding[] } | { error: string }> {
  const found = await actorPost(actor, postId, "edit_posts");
  if ("error" in found) return found;
  const parsed = z.string().trim().min(1, "Write a caption.").max(2200).safeParse(caption);
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  if (!UPCOMING.has(found.post.status)) return { error: "This post has already gone out." };
  try {
    // A caption puts a waiting post on the schedule.
    if (found.post.status !== "scheduled" && (await accountMissing(found.post))) return { error: NO_ACCOUNT };
    const { findings } = await changePostCaption(postId, parsed.data);
    await note(found.post, actor, "edit", "caption changed");
    refresh();
    return { ok: true, findings };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Couldn't save the caption." };
  }
}

export async function setPostTime(actor: PlannerActor, postId: string, date: string, time: string): Promise<{ ok: true } | { error: string }> {
  const found = await actorPost(actor, postId, "edit_posts");
  if ("error" in found) return found;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return { error: "Pick a valid date and time." };
  try {
    await changePostTime(postId, date, time);
    await note(found.post, actor, "move", `moved to ${date} ${time}`);
    refresh();
    return { ok: true };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Couldn't change the time." };
  }
}

export async function deletePost(actor: PlannerActor, postId: string): Promise<{ ok: true } | { error: string }> {
  const found = await actorPost(actor, postId, "edit_posts");
  if ("error" in found) return found;
  const { post } = found;
  if (!UPCOMING.has(post.status)) return { error: "This post has already gone out, so it isn't removed from here." };
  try {
    await removePost(postId);
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Couldn't delete the post." };
  }
  // The post is gone, so it can't wait for the activity report: Shoaib hears now.
  if (isResendConfigured) {
    const { data: project } = await db.from("client_projects").select("name").eq("id", post.project_id).maybeSingle();
    const where = actor.via === "mcp" ? "through Claude/ChatGPT (user MCP)" : "through the client portal";
    await resend.emails
      .send({
        from: fromEmail,
        to: toEmail,
        subject: `${project?.name ?? "A client"}: a post was deleted from the ${actor.via === "mcp" ? "user MCP" : "portal"}`,
        text: `${actor.email} deleted ${post.original_filename} (${plannerDayLabel(post.scheduled_at)}, was ${post.status.replace("_", " ")}) from ${project?.name ?? "their project"} ${where}.`,
      })
      .catch((e: unknown) => console.error("[planner] delete notify failed:", e));
  }
  refresh();
  return { ok: true };
}

export async function publishPostNow(actor: PlannerActor, postId: string, confirmChecks = false): Promise<PublishNowResult> {
  const found = await actorPost(actor, postId, "publish_posts");
  if ("error" in found) return { status: "error", message: found.error };
  try {
    if (await accountMissing(found.post)) return { status: "error", message: NO_ACCOUNT };
    const res = await publishNow(postId, confirmChecks);
    if (res.status === "published") await note(found.post, actor, "publish", "published now");
    return res;
  } catch (error) {
    return { status: "error", message: error instanceof Error ? error.message : "Couldn't publish the post." };
  } finally {
    refresh();
  }
}

/** Download, for someone who can edit or publish (the file is theirs). */
export async function postDownloadUrl(actor: PlannerActor, postId: string): Promise<{ url: string } | { error: string }> {
  let found = await actorPost(actor, postId, "edit_posts");
  if ("error" in found) found = await actorPost(actor, postId, "publish_posts");
  if ("error" in found) return found;
  if (found.post.status === "posted") return { error: "This post's file was removed after it went out." };
  try {
    return { url: await presignDownload(found.post.media_key, found.post.original_filename || "post", 300) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Couldn't get the file." };
  }
}

/** "Change image": a new picture or video for the post; caption, day/time and platforms stay. */
export async function replacePostFile(actor: PlannerActor, postId: string, key: string, name: string): Promise<{ ok: true; notes: string[] } | { error: string }> {
  const found = await actorPost(actor, postId, "edit_posts");
  if ("error" in found) return found;
  if (typeof key !== "string" || typeof name !== "string" || name.length > 300) return { error: "That file couldn't be read." };
  try {
    const { notes } = await replacePostMedia(postId, { key, name });
    await note(found.post, actor, "edit", `image changed (was ${found.post.original_filename})`);
    refresh();
    return { ok: true, notes };
  } catch (error) {
    const { count } = await db.from("scheduled_posts").select("id", { count: "exact", head: true }).eq("media_key", key);
    if (!count && ownKey(found.post.project_id, key)) await deleteObject(key).catch(() => undefined);
    return { error: error instanceof Error ? error.message : "Couldn't change the file." };
  }
}

export type NewPostResult =
  | { status: "scheduled"; postId: string; findings: Finding[] }
  | { status: "published"; postId: string; ok: boolean; note: string | null }
  | { status: "confirm"; postId: string; findings: Finding[] }
  | { status: "blocked"; postId: string; findings: Finding[] }
  | { status: "error"; message: string };

export const newPostSchema = z.object({
  projectId: z.string().uuid(),
  file: z.object({ key: z.string().min(1).max(512), name: z.string().min(1).max(300) }),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullish(),
  caption: z.string().trim().min(1, "Write a caption.").max(2200),
  action: z.enum(["schedule", "publish"]),
});

/**
 * Add post with the client's own caption: "Schedule" (Edit posts) or "Publish
 * now" (Publish now). The file is already in storage. A FIX finding leaves it
 * on the planner waiting for a caption; CHECK findings need "Publish anyway".
 */
export async function createPost(actor: PlannerActor, input: z.input<typeof newPostSchema>): Promise<NewPostResult> {
  const parsed = newPostSchema.safeParse(input);
  if (!parsed.success) return { status: "error", message: parsed.error.issues[0]?.message ?? "That post couldn't be read." };
  const { projectId, file, date, time, caption, action } = parsed.data;
  if (!actorCan(actor, action === "publish" ? "publish_posts" : "edit_posts")) return { status: "error", message: action === "publish" ? "Publishing isn't switched on for you." : "Scheduling isn't switched on for you." };
  if (!(await actorProject(actor, projectId))) return { status: "error", message: "That business isn't one of yours." };
  if (!ownKey(projectId, file.key)) return { status: "error", message: "That file couldn't be read." };

  const scheduledAt = time ? pktToScheduledAt(date, time) : dateToScheduledAt(date);
  if (action === "schedule" && new Date(scheduledAt).getTime() <= Date.now() + 60_000) {
    await deleteObject(file.key).catch(() => undefined);
    return { status: "error", message: time ? "That time has already passed (Pakistan time). Pick a later time." : "The usual time (10:00 AM) has passed for that day. Pick a time." };
  }

  const by = actorLabel(actor);
  let postId: string;
  let leftOut: Finding[] = [];
  try {
    const video = Boolean((await headObject(file.key))?.contentType.startsWith("video/"));
    if (await accountMissing({ project_id: projectId, post_type: video ? "reel" : "post" })) throw new Error(NO_ACCOUNT);
    const reel = video ? await reelFields(projectId, file) : null;
    leftOut = reel?.leftOut ?? [];
    postId = await createScheduledPost({
      project_id: projectId,
      media_key: file.key,
      original_filename: file.name,
      scheduled_at: scheduledAt,
      ...(time ? { time_manual: true } : {}),
      fromClient: { email: by, note: null },
      ...reel?.fields,
    });
  } catch (error) {
    await deleteObject(file.key).catch(() => undefined);
    return { status: "error", message: error instanceof DuplicateMediaError ? error.message : error instanceof Error ? error.message : "Couldn't add the post." };
  }
  const mark = (what: string) => markClientActivity([postId], { at: new Date().toISOString(), by, kind: "upload", note: what });

  // The checks first, judged for when it goes out; a FIX keeps it off the schedule.
  const { findings } = await preflightPost({ postId, caption, scheduledAt: action === "publish" ? new Date().toISOString() : scheduledAt }).catch(() => ({ findings: [] as Finding[] }));
  const fixes = findings.filter((f) => f.severity === "fix");
  const checks = [...leftOut, ...findings.filter((f) => f.severity !== "fix" && f.code !== "no-caption")];
  if (fixes.length) {
    await mark("added, waiting for a caption (the client's caption had a mistake)");
    refresh();
    return { status: "blocked", postId, findings: fixes };
  }

  try {
    if (action === "schedule") {
      await changePostCaption(postId, caption);
      await mark(`added and scheduled by the client for ${date}${time ? ` ${time}` : ""}`);
      refresh();
      return { status: "scheduled", postId, findings: checks };
    }
    if (checks.length) {
      await mark("added, waiting for the client to confirm Publish now");
      refresh();
      return { status: "confirm", postId, findings: checks };
    }
    return await publishWithCaption(postId, caption, by);
  } catch (error) {
    refresh();
    return { status: "error", message: error instanceof Error ? error.message : "Couldn't finish the post." };
  }
}

/** Sets the caption and sends the post out now (checks already passed or confirmed). */
async function publishWithCaption(postId: string, caption: string, by: string): Promise<NewPostResult> {
  // No Facebook draft at Meta first: it would only be cancelled again.
  await setCaptionAndSchedule(postId, caption);
  const res = await publishNow(postId, true);
  await markClientActivity([postId], { at: new Date().toISOString(), by, kind: "upload", note: res.status === "published" ? "added and published now by the client" : "added; Publish now didn't go through" });
  refresh();
  if (res.status === "published") return { status: "published", postId, ok: res.ok, note: res.note };
  // Not out: it mustn't slip out later on the cron either, so it waits for a caption again.
  await db.from("scheduled_posts").update({ status: "pending_caption" }).eq("id", postId).eq("status", "scheduled");
  if (res.status === "error") return { status: "error", message: `${res.message} It waits on the planner.` };
  return { status: res.status, postId, findings: res.findings };
}

/** "Publish anyway" after the CHECK findings of a new post. */
export async function confirmNewPost(actor: PlannerActor, postId: string, caption: string): Promise<NewPostResult> {
  const found = await actorPost(actor, postId, "publish_posts");
  if ("error" in found) return { status: "error", message: found.error };
  const parsed = z.string().trim().min(1).max(2200).safeParse(caption);
  if (!parsed.success) return { status: "error", message: "Write a caption." };
  // Only a post the client added themselves (Add post said "check these first"), never one waiting for Shoaib's caption.
  if (found.post.status !== "pending_caption" || !found.post.uploaded_by_email) return { status: "error", message: "This post isn't waiting any more." };
  try {
    if (await accountMissing(found.post)) return { status: "error", message: NO_ACCOUNT };
    return await publishWithCaption(postId, parsed.data, actorLabel(actor));
  } catch (error) {
    return { status: "error", message: error instanceof Error ? error.message : "Couldn't publish the post." };
  }
}

// ── Upload graphics ──────────────────────────────────────────────────

export const uploadSchema = z.object({
  projectId: z.string().uuid(),
  // Required: the Planner calendar only shows dated posts (Shoaib can drag it to another day afterwards).
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick the day it should go out."),
  note: z.string().trim().max(1000).nullable(),
  files: z.array(z.object({ key: z.string().min(1).max(512), name: z.string().min(1).max(300) })).min(1).max(30),
});

/** Final, approved graphics go onto the planner as 'pending_caption' posts; nothing publishes until the caption is written. */
export async function createUploads(actor: PlannerActor, input: z.input<typeof uploadSchema>): Promise<{ ok: true; created: number; repeats: string[]; ids: string[] } | { error: string }> {
  const parsed = uploadSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Those uploads couldn't be read." };
  const { projectId, date, note: clientNote, files } = parsed.data;
  if (!actorCan(actor, "uploads")) return { error: "Uploading isn't switched on for you." };
  if (!(await actorProject(actor, projectId))) return { error: "That business isn't one of yours." };
  // Only files uploaded into this project's own folder, never a key that points somewhere else in the bucket.
  if (files.some((f) => !ownKey(projectId, f.key))) return { error: "Those uploads couldn't be read." };

  const email = actorLabel(actor);
  const ids: string[] = [];
  const repeats: string[] = [];
  for (const [i, file] of files.entries()) {
    const post = { project_id: projectId, media_key: file.key, original_filename: file.name, scheduled_at: dateToScheduledAt(date, i * 5) };
    try {
      ids.push(await createScheduledPost({ ...post, fromClient: { email, note: clientNote || null } }));
    } catch (error) {
      // Already on the planner (the same file, whatever its name): not added twice.
      if (error instanceof DuplicateMediaError) {
        repeats.push(file.name);
        await deleteObject(file.key).catch(() => undefined);
        continue;
      }
      // Before the uploader/note columns exist: still save the post itself.
      try {
        ids.push(await createScheduledPost(post));
      } catch {
        return { error: ids.length ? `Saved ${ids.length} of ${files.length} — please try the rest again.` : "Couldn't save your uploads — please try again." };
      }
    }
  }
  const created = ids.length;
  if (created === 0) return { error: `${repeats.join(", ")} ${repeats.length === 1 ? "is" : "are"} already on the planner.` };

  // Reported in one email when this person's upload session ends (lib/upload-digest.ts). Only before that column exists: email now.
  const reportedLater = await markClientActivity(ids, { at: new Date().toISOString(), by: email, kind: "upload", note: clientNote || null });
  if (!reportedLater && isResendConfigured) {
    const [{ data: client }, { data: project }] = await Promise.all([
      db.from("clients").select("name").eq("id", actor.clientId).maybeSingle(),
      db.from("client_projects").select("name").eq("id", projectId).maybeSingle(),
    ]);
    await resend.emails
      .send({
        from: fromEmail,
        to: toEmail,
        subject: `${project?.name ?? client?.name ?? "A client"}: ${created} new graphic${created === 1 ? "" : "s"} uploaded`,
        text: `${email} (${client?.name ?? "client"}) uploaded ${created} graphic${created === 1 ? "" : "s"} for ${project?.name ?? "a project"} through the client ${actor.via === "mcp" ? "user MCP" : "portal"}.\nFor: ${date}${clientNote ? `\nNote: ${clientNote}` : ""}\n\nThey're on the Planner, waiting for captions.`,
      })
      .catch((e: unknown) => console.error("[planner] upload notify failed:", e));
  }
  refresh();
  return { ok: true, created, repeats, ids };
}

/** A client takes back their own upload while it still waits for a caption (or needs changes); never one Shoaib made or one already scheduled. */
export async function deleteUpload(actor: PlannerActor, postId: string): Promise<{ ok: true } | { error: string }> {
  const found = await actorPost(actor, postId, "uploads");
  if ("error" in found) return { error: found.error === "Post not found." ? "Not found." : found.error };
  const { post } = found;
  if (!post.uploaded_by_email || (post.status !== "pending_caption" && post.status !== "needs_changes")) {
    return { error: "This one is already being prepared — ask me if it needs to change." };
  }
  await deleteScheduledPost(post.id);
  refresh();
  return { ok: true };
}

/** The corrected image for a post marked "needs changes": it takes the old one's place and goes back for a caption. */
export async function replaceUpload(actor: PlannerActor, postId: string, file: { key: string; name: string }): Promise<{ ok: true } | { error: string }> {
  const found = await actorPost(actor, postId, "uploads");
  if ("error" in found) return { error: found.error === "Post not found." ? "Not found." : found.error };
  const { post } = found;
  if (post.status !== "needs_changes") return { error: "This post doesn't need changes any more." };
  if (!ownKey(post.project_id, file.key)) return { error: "That image couldn't be read." };

  let before;
  try {
    before = await replaceFlaggedPostMedia(postId, file);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Couldn't replace the image — please try again." };
  }
  // The rejected image isn't needed any more.
  if (before.media_key !== file.key) await deleteObject(before.media_key).catch(() => {});

  const reportedLater = await markClientActivity([postId], { at: new Date().toISOString(), by: actorLabel(actor), kind: "fix", fixed: { from: before.original_filename, issue: before.review_note ?? null } });
  if (!reportedLater && isResendConfigured) {
    const { data: project } = await db.from("client_projects").select("name").eq("id", post.project_id).maybeSingle();
    await resend.emails
      .send({
        from: fromEmail,
        to: toEmail,
        subject: `${project?.name ?? "A client"}: a post was fixed and re-uploaded`,
        text: `${actorLabel(actor)} replaced ${before.original_filename} with ${file.name} for ${project?.name ?? "a project"} (${plannerDayLabel(before.scheduled_at)}).\nWhat needed changing: ${before.review_note ?? "—"}\n\nIt's back on the Planner, waiting for a caption.`,
      })
      .catch((e: unknown) => console.error("[planner] replace notify failed:", e));
  }
  refresh();
  return { ok: true };
}
