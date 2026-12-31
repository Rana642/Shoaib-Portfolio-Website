import "server-only";
import { db } from "./dashboard/db";
import { copyObject, deleteObject, fetchObject, headObject, uploadObject } from "./storage";
import { storyFrame } from "./story-frame";
import { listSocialAccountsForProject } from "./social-accounts";
import type { ScheduledPost } from "./dashboard/types";

/**
 * Standing rule (Shoaib, 2026-10-16): every post, Reel and video that goes
 * out — from the dashboard, the client portal, bulk upload or MCP — is also
 * shared as a Story on the project's Facebook Page and Instagram.
 *
 * Called by the social cron right after the post itself is published, so a
 * post that's held, flagged or still waiting for a caption never leaks out
 * as a Story. The media is copied inside R2 first (the cron deletes the
 * post's own file once it's live), and the story row is due at once, so the
 * next cron run (within a minute) posts it through the normal Story path.
 * One story per post (unique story_of_post_id).
 *
 * Only when the project has no Story of its own that day (Shoaib,
 * 2026-12-31): one we scheduled, or one from its Drive folder, means none is
 * made here.
 */

/**
 * Projects that opt out of the standing rule above. CLIF (Serge, 2026-11-01):
 * a Story is never published as a side effect of a post — every Story
 * campaign needs its own content approval and publication approval. Their
 * Stories are only ever scheduled on purpose (post_type "story"), which this
 * function never touches.
 */
const NO_AUTO_STORY_PROJECT_IDS = new Set([
  "28d48765-41cf-47d8-b414-c22414301223", // Clif - Come Live in France
]);

/**
 * Off for every project (Shoaib, 2026-12-08). Meta Developer Policies 2.6:
 * Stories published through the app must carry no logos, watermarks,
 * calls-to-action or promotional content, and our posts carry all of them.
 * Stories scheduled on purpose (post_type "story") are unaffected.
 */
const AUTO_STORY_COPY = false;

const PKT_MS = 5 * 3600_000;
const DAY_MS = 24 * 3600_000;

/** The Pakistan-time day an instant falls in, as UTC instants [from, to). */
export function pktDayRange(at: number): { from: string; to: string } {
  const from = Math.floor((at + PKT_MS) / DAY_MS) * DAY_MS - PKT_MS;
  return { from: new Date(from).toISOString(), to: new Date(from + DAY_MS).toISOString() };
}

/** Whether the project has a Story of its own, sent or still to go, that day. Null: the lookup failed. */
async function hasOwnStory(projectId: string, at: number): Promise<boolean | null> {
  const { from, to } = pktDayRange(at);
  const { data, error } = await db
    .from("scheduled_posts")
    .select("id")
    .eq("project_id", projectId)
    .eq("post_type", "story")
    .is("story_of_post_id", null)
    .in("status", ["scheduled", "posted"])
    .gte("scheduled_at", from)
    .lt("scheduled_at", to)
    .limit(1);
  return error ? null : (data ?? []).length > 0;
}

/**
 * Called just before a due post is published. True: don't publish it. A Story
 * made here is removed when the project got its own Story for that day after it
 * was queued; when the lookup fails it only waits for the next run.
 */
export async function ownStoryReplacesCopy(post: ScheduledPost): Promise<boolean> {
  if (post.post_type !== "story" || !post.story_of_post_id) return false;
  // Already out on one platform: let it finish.
  const sent = (post.result ?? {}) as { live?: { ok: boolean }[]; pending?: unknown };
  if (sent.pending || sent.live?.some((r) => r.ok)) return false;
  const own = await hasOwnStory(post.project_id, new Date(post.scheduled_at ?? Date.now()).getTime());
  if (own === false) return false;
  if (own) {
    const { error } = await db.from("scheduled_posts").delete().eq("id", post.id).eq("status", "scheduled");
    if (!error) await deleteObject(post.media_key).catch(() => undefined);
  }
  return true;
}

export async function queueStoryCopy(post: ScheduledPost): Promise<"queued" | "skipped"> {
  if (!AUTO_STORY_COPY) return "skipped";
  if (NO_AUTO_STORY_PROJECT_IDS.has(post.project_id)) return "skipped";
  if ((post.post_type ?? "post") === "story" || post.story_of_post_id) return "skipped";
  const accounts = await listSocialAccountsForProject(post.project_id);
  let platforms = ["facebook", "instagram"].filter((p) => accounts.some((a) => a.platform === p));
  // A post meant only for other platforms (e.g. LinkedIn only) stays off Stories too.
  if (post.target_platforms?.length) platforms = platforms.filter((p) => post.target_platforms!.includes(p));
  if (!platforms.length) return "skipped";

  const { data: existing } = await db.from("scheduled_posts").select("id").eq("story_of_post_id", post.id).maybeSingle();
  if (existing) return "skipped";

  // A failed lookup skips too: a missing Story is better than a double one.
  if ((await hasOwnStory(post.project_id, Date.now())) !== false) return "skipped";

  const head = await headObject(post.media_key).catch(() => null);
  if (!head) return "skipped";

  const ext = post.media_key.split(".").pop() ?? "jpg";
  // A photo is redrawn as a full 9:16 frame (lib/story-frame.ts) so the
  // Story shows the whole post instead of a zoomed, side-cropped one.
  // Videos are copied as they are; if the redraw fails, the plain copy
  // still goes out.
  let storyKey = `planner/${post.project_id}/post-stories/${post.id}.${ext}`;
  const isPhoto = head.contentType.startsWith("image/") || /^(jpe?g|png|webp)$/i.test(ext);
  let framed = false;
  if (isPhoto) {
    try {
      const { buffer } = await fetchObject(post.media_key);
      storyKey = `planner/${post.project_id}/post-stories/${post.id}.jpg`;
      await uploadObject(storyKey, await storyFrame(buffer), "image/jpeg");
      framed = true;
    } catch {
      storyKey = `planner/${post.project_id}/post-stories/${post.id}.${ext}`;
    }
  }
  if (!framed) await copyObject(post.media_key, storyKey);
  const { error } = await db.from("scheduled_posts").insert({
    project_id: post.project_id,
    media_key: storyKey,
    original_filename: `Story · ${post.original_filename}`,
    scheduled_at: new Date().toISOString(),
    caption: null,
    status: "scheduled",
    post_type: "story",
    target_platforms: platforms,
    story_of_post_id: post.id,
  });
  if (error) throw new Error(error.message);
  return "queued";
}
