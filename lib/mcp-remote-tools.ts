import "server-only";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { db } from "./dashboard/db";
import { listPendingCaptionPosts, getScheduledPost, setCaptionAndSchedule, countPostsNeedingChanges, nativeDraftChangeable } from "./scheduled-posts";
import { registerPostReviewTools } from "./post-review-tools";
import { preflightPost } from "./post-preflight";
import { registerPostListingTools } from "./post-listing-tools";
import { registerLinkedInPageTools } from "./linkedin-page-tools";
import { registerSocialInsightsTools } from "./social-insights-tools";
import { fetchObject } from "./storage";
import { rescheduleNativePosts, submitNativeScheduleForPost } from "./social-post";
import { registerBestTimeTool } from "./social-best-times";
import { publishNow } from "./social-publish-now";
import { registerPlannerTools } from "./mcp-planner-tools";

/**
 * The remote (Claude web/mobile/desktop) counterpart to mcp/tools/social.ts
 * — deliberately a small starting subset (list → view image → caption +
 * schedule), not the full local toolset, per Shoaib's "start small" call.
 * Registered onto a fresh McpServer per request (app/api/mcp/route.ts runs
 * stateless on Vercel), so this stays cheap to construct.
 */

function formatError(error: unknown): string {
  return `Error: ${error instanceof Error ? error.message : String(error)}`;
}

type ProjectRow = {
  id: string;
  name: string;
  posting_instructions: string | null;
  clients: { name: string } | { name: string }[] | null;
};

function projectLabel(p: ProjectRow): string {
  const clientName = Array.isArray(p.clients) ? p.clients[0]?.name : p.clients?.name;
  return `${clientName ?? "Unknown"} — ${p.name}`;
}

async function projectContextMap(): Promise<Map<string, { label: string; postingInstructions: string | null }>> {
  const { data } = await db.from("client_projects").select("id, name, posting_instructions, clients(name)");
  const rows = (data ?? []) as ProjectRow[];
  return new Map(rows.map((p) => [p.id, { label: projectLabel(p), postingInstructions: p.posting_instructions }]));
}

export function registerRemoteSocialTools(server: McpServer): void {
  server.registerTool(
    "social_list_pending_posts",
    {
      title: "List Pending-Caption Posts",
      description: `Lists images uploaded via the Planner calendar that still need a caption (status='pending_caption').

For each, use social_get_post_image to view the image (which also returns that project's posting style guide, if one is set — follow it when writing the caption). Check every post first: anything with a mistake goes to social_request_changes; the rest get social_set_caption_and_schedule.

Posts held with 'needs_changes' are not listed — they come back here once the uploader replaces the image. To see posts of ANY status (held, scheduled, posted) or to count posts per client, use social_list_posts.

Returns (JSON): { count, posts: [{ id, project_label, original_filename, scheduled_at, posting_instructions }] }`,
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      try {
        const [posts, projects, held] = await Promise.all([listPendingCaptionPosts(), projectContextMap(), countPostsNeedingChanges()]);
        const rows = posts.map((p) => {
          const ctx = projects.get(p.project_id);
          return {
            id: p.id,
            project_label: ctx?.label ?? "Unknown project",
            original_filename: p.original_filename,
            scheduled_at: p.scheduled_at,
            posting_instructions: ctx?.postingInstructions ?? null,
          };
        });
        const lines = [`# Pending posts (${rows.length})`, ""];
        for (const r of rows) {
          lines.push(`- \`${r.id}\` — **${r.project_label}** — ${r.original_filename} (${r.scheduled_at ?? "no date set"})`);
          if (r.posting_instructions) lines.push(`  Posting style: ${r.posting_instructions}`);
        }
        if (held) lines.push("", `${held} more ${held === 1 ? "is" : "are"} held for changes, waiting for the uploader's new image.`);
        return {
          content: [{ type: "text", text: lines.join("\n") }],
          structuredContent: { count: rows.length, posts: rows },
        };
      } catch (error) {
        return { content: [{ type: "text", text: formatError(error) }], isError: true };
      }
    }
  );

  server.registerTool(
    "social_get_post_image",
    {
      title: "Get Post Image",
      description: `Fetches the actual image for a pending/queued post so you can read any text in it (OCR) and write a caption. Also returns that post's project posting style guide, if one is set — follow it (emoji use, tone, language, do's and don'ts) when writing the caption, without needing to be told again.

Args:
  - postId (string, UUID): from social_list_pending_posts.

Returns: the image itself (view it directly), plus the post's original filename and posting style guide as text.

This preview is for your captioning work. To give the USER the file or a link (open/download), or to show a held/scheduled/posted post, use social_get_post_image_url.`,
      inputSchema: { postId: z.string().uuid() },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ postId }: { postId: string }) => {
      try {
        const post = await getScheduledPost(postId);
        if (!post) return { content: [{ type: "text", text: `Error: No post found with id '${postId}'.` }], isError: true };
        // A Reel's media is a video — show its cover image instead, if any.
        const isReel = post.post_type === "reel";
        // A Reel, or a story that is a video: never send the video as an image.
        const isVideo = isReel || /\.(mp4|mov)$/i.test(post.media_key);
        const imageKey = isVideo ? post.cover_key : post.media_key;
        const [image, projects] = await Promise.all([imageKey ? fetchObject(imageKey) : Promise.resolve(null), projectContextMap()]);
        const ctx = projects.get(post.project_id);
        const styleText = ctx?.postingInstructions
          ? `Posting style for ${ctx.label}: ${ctx.postingInstructions}`
          : `No posting style guide set for ${ctx?.label ?? "this project"} — use your own judgement.`;
        const heldText =
          post.status === "needs_changes"
            ? `\nHELD — needs changes: ${post.review_note ?? "(no note)"} Don't schedule it until the image is replaced or the flag is cleared.`
            : "";
        const reelText = isReel
          ? `\nThis is a video Reel (Facebook + Instagram). ${image ? "Shown: its cover image." : "It has no cover image — ask what the video shows before writing the caption."}`
          : "";
        return {
          content: [
            { type: "text", text: `File: ${post.original_filename}${heldText}${reelText}\n${styleText}` },
            ...(image ? [{ type: "image" as const, data: image.buffer.toString("base64"), mimeType: image.contentType }] : []),
          ],
        };
      } catch (error) {
        return { content: [{ type: "text", text: formatError(error) }], isError: true };
      }
    }
  );

  server.registerTool(
    "social_set_caption_and_schedule",
    {
      title: "Set Caption And Schedule",
      description: `Finishes a pending-caption post: sets its caption and moves it to status='scheduled'. The cron that actually publishes runs every minute, so a post goes out within about a minute of its scheduled time (several due together go out one after another).

Args:
  - postId (string, UUID)
  - caption (string): the caption to post.
  - scheduledAt (string, ISO datetime, optional): overrides the date the post was uploaded onto in the planner calendar. Omit to keep that date.

Returns: confirmation text.`,
      inputSchema: {
        postId: z.string().uuid(),
        caption: z.string().min(1).max(2200),
        scheduledAt: z.string().datetime().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ postId, caption, scheduledAt }: { postId: string; caption: string; scheduledAt?: string }) => {
      try {
        const post = await getScheduledPost(postId);
        if (!post) return { content: [{ type: "text", text: `Error: No post found with id '${postId}'.` }], isError: true };
        if (!scheduledAt && !post.scheduled_at) {
          return {
            content: [{ type: "text", text: "Error: This post has no date guess from its filename — pass scheduledAt explicitly." }],
            isError: true,
          };
        }
        // Already handed to Meta's scheduler (a second call to change the
        // time/caption): cancel that draft and resubmit, or Meta would still
        // publish the old one too.
        const hadNative = Boolean((post.result as { native?: unknown[] } | null)?.native?.length);
        // Pre-flight: advisory only (never blocks); a failure here must not stop scheduling.
        const preflight = await preflightPost({ postId, caption, scheduledAt }).then((o) => o.text, () => "");
        await setCaptionAndSchedule(postId, caption, scheduledAt);
        // Best-effort: hand any eligible Facebook account straight to
        // Meta's own scheduler now rather than waiting for the cron. Only
        // while nothing has gone out yet: a redo could delete a live
        // Facebook post or send the rest again.
        const updated = await getScheduledPost(postId);
        if (updated && nativeDraftChangeable({ ...updated, result: post.result })) {
          if (hadNative) await rescheduleNativePosts(postId);
          else await submitNativeScheduleForPost(postId);
        }
        return { content: [{ type: "text", text: `Scheduled for ${scheduledAt ?? post.scheduled_at}.${preflight ? `

${preflight}
If a FIX item is right, change it with social_set_caption_and_schedule again (caption) or social_request_changes (picture).` : ""}` }] };
      } catch (error) {
        return { content: [{ type: "text", text: formatError(error) }], isError: true };
      }
    }
  );

  server.registerTool(
    "social_publish_now",
    {
      title: "Publish a planner post now",
      description:
        "Publishes one scheduled Planner post at once instead of at its time. The same pre-flight checks as scheduling run first: any FIX item stops it (fix with social_set_caption_and_schedule or social_request_changes); CHECK items stop it until you look and call again with confirmChecks true. A Facebook copy already scheduled on Meta is cancelled first so it never goes out twice. Answers each platform's result.",
      inputSchema: {
        postId: z.string().uuid(),
        confirmChecks: z.boolean().optional().describe("true after you have looked at the CHECK items and they are fine"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ postId, confirmChecks }: { postId: string; confirmChecks?: boolean }) => {
      try {
        const res = await publishNow(postId, confirmChecks ?? false);
        const list = (items: { severity: string; en: string; ur: string }[]) => items.map((f) => `- ${f.severity.toUpperCase()}: ${f.en} (${f.ur})`).join("\n");
        if (res.status === "error") return { content: [{ type: "text", text: `Not published: ${res.message}` }], isError: true };
        if (res.status === "blocked") return { content: [{ type: "text", text: `Not published, fix these first:\n${list(res.findings)}` }], isError: true };
        if (res.status === "confirm") return { content: [{ type: "text", text: `Not published yet. Look at these, then call again with confirmChecks true if they are fine:\n${list(res.findings)}` }] };
        const lines = res.platforms.map((p) => `- ${p.platform} ${p.label}: ${p.ok ? "OK" : `FAILED ${p.error ?? ""}`}`).join("\n");
        return { content: [{ type: "text", text: `${res.ok ? "Published." : "Published with problems."}${res.note ? ` ${res.note}` : ""}\n${lines}` }] };
      } catch (error) {
        return { content: [{ type: "text", text: formatError(error) }], isError: true };
      }
    }
  );

  registerPlannerTools(server);
  registerPostReviewTools(server);
  registerBestTimeTool(server);
  registerPostListingTools(server);
  registerLinkedInPageTools(server);
  registerSocialInsightsTools(server);
}
