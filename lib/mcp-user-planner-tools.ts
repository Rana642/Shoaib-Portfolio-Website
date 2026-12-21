import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { db } from "./dashboard/db";
import { getClientFeatures } from "./dashboard/portal-users";
import { portalClientId } from "./dashboard/roles";
import { loadMedia } from "./planner-intake";
import { uploadObject, deleteObject } from "./storage";
import { rateLimit } from "./rate-limit";
import { plannerDayLabel } from "./post-review";
import { dateToScheduledAt } from "./scheduled-posts";
import { actorCan, mcpPlannerActor, type PlannerActor, type PortalRow } from "./portal/planner-access";
import * as core from "./portal/planner-core";
import type { Finding } from "./post-preflight-checks";

/**
 * Group "planner" of the restricted user MCP (Shoaib 2026-11-26, first user:
 * Serge Abi). The person gets exactly what their client-portal login (same
 * email) can do on the Planner, worked out again on every call, and every
 * change runs the portal's own code (lib/portal/planner-core.ts). Deleting and
 * publishing need confirm=true; changes are limited per hour.
 */

export const PLANNER_INSTRUCTIONS =
  "Planner: you can also work on the user's social media planner, exactly as far as their business portal allows (planner_access says what). Times are Pakistan time. Before planner_delete_post or planner_publish_now, show the user what will happen and call again with confirm=true only after they say yes. When a tool returns findings, tell the user each one in plain words.";

const CHANGES_PER_HOUR = 30;
const PUBLISHES_PER_HOUR = 5;

const ok = (text: string, structured?: Record<string, unknown>) => ({ content: [{ type: "text" as const, text }], ...(structured ? { structuredContent: structured } : {}) });
const fail = (error: unknown) => ({ content: [{ type: "text" as const, text: `Error: ${error instanceof Error ? error.message : String(error)}` }], isError: true });

const chatFileSchema = z.object({ download_url: z.string().url(), file_id: z.string(), mime_type: z.string().nullish(), file_name: z.string().nullish() }).passthrough();
const projectArg = z.string().min(2).max(200).optional().describe("Project name. Leave it out when you have only one project.");
const postIdArg = z.string().uuid().describe("The post's id, from planner_list_posts.");
const dateArg = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("YYYY-MM-DD (Pakistan time).");
const timeArg = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).describe("HH:MM, 24-hour, Pakistan time.");
const fileArgs = {
  file: chatFileSchema.optional().describe("The picture or video from the chat."),
  url: z.string().url().max(2000).optional().describe("Or a public link to it (a Google Drive file link works)."),
};

type User = { id: string; email: string; project_ids: string[] };

/** The person's Planner access right now, from their portal login. */
async function plannerActor(user: User): Promise<PlannerActor> {
  const { data, error } = await db.from("client_portal_users").select("user_id, client_id, role, permissions, project_ids").eq("email", user.email.toLowerCase());
  if (error) throw new Error("Couldn't check your portal access. Try again in a moment.");
  // One email in two clients' portals would be ambiguous: nothing rather than a guess.
  const rows = (data ?? []) as (PortalRow & { user_id: string })[];
  const row = rows.length === 1 ? rows[0] : null;
  if (!row) throw new Error("Your email has no business portal login, so the Planner isn't available here. Ask Shoaib.");
  // The portal login itself must still exist and belong to that client, as getPortalUser requires.
  const { data: login } = await db.auth.admin.getUserById(row.user_id);
  if (!login?.user || portalClientId(login.user) !== row.client_id) throw new Error("Your business portal login isn't active, so the Planner isn't available here. Ask Shoaib.");
  const [features, { data: projects }] = await Promise.all([getClientFeatures(row.client_id), db.from("client_projects").select("id").eq("client_id", row.client_id)]);
  const actor = mcpPlannerActor(user.email, row, features, user.project_ids, ((projects ?? []) as { id: string }[]).map((p) => p.id));
  if (!actor) throw new Error("Your email has no business portal login, so the Planner isn't available here. Ask Shoaib.");
  return actor;
}

async function myProject(actor: PlannerActor, name?: string): Promise<{ id: string; name: string }> {
  const ids = actor.projectIds ?? [];
  if (!ids.length) throw new Error("No project is open to you here.");
  const { data } = await db.from("client_projects").select("id, name").in("id", ids).eq("client_id", actor.clientId);
  const rows = (data ?? []) as { id: string; name: string }[];
  if (!name) {
    if (rows.length === 1) return rows[0];
    throw new Error(`Say which project: ${rows.map((r) => r.name).join(", ")}.`);
  }
  const needle = name.toLowerCase().trim();
  const hits = rows.filter((r) => r.name.toLowerCase().includes(needle) || needle.includes(r.name.toLowerCase()));
  if (hits.length !== 1) throw new Error(hits.length ? `"${name}" matches more than one project: ${hits.map((r) => r.name).join(", ")}.` : `No project of yours matches "${name}". Yours: ${rows.map((r) => r.name).join(", ")}.`);
  return hits[0];
}

async function limit(user: User, kind: "change" | "publish") {
  const ok = kind === "publish" ? await rateLimit(`mcp-planner-publish:${user.id}`, PUBLISHES_PER_HOUR, 3600) : await rateLimit(`mcp-planner-change:${user.id}`, CHANGES_PER_HOUR, 3600);
  if (!ok) throw new Error(kind === "publish" ? `That's ${PUBLISHES_PER_HOUR} posts published in an hour, the limit here. Try again later or use the portal.` : `That's ${CHANGES_PER_HOUR} planner changes in an hour, the limit here. Try again later.`);
}

/** Puts a chat file into the project's planner folder, as the portal's upload does. */
async function storeFile(projectId: string, src: { file?: z.infer<typeof chatFileSchema>; url?: string }, allowVideo: boolean): Promise<{ key: string; name: string }> {
  const media = await loadMedia({ file: src.file ?? null, url: src.url ?? null });
  if (media.video && !allowVideo) throw new Error("Only JPG, PNG or WebP pictures can be uploaded here.");
  const key = `social/${projectId}/${randomUUID()}-${media.name.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/\.{2,}/g, "_").slice(-150)}`;
  await uploadObject(key, media.buffer, media.mime);
  return { key, name: media.name };
}

const pkt = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-GB", { timeZone: "Asia/Karachi", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "no date");
const STATUS: Record<string, string> = { pending_caption: "waiting for a caption", needs_changes: "needs changes", scheduled: "scheduled", posted: "posted" };
const findingsText = (findings: Finding[]) => (findings.length ? `\n${findings.map((f) => `- ${f.severity === "fix" ? "Must fix" : "Check"}: ${f.en}`).join("\n")}` : "");
const unwrap = <T,>(res: T | { error: string }): T => {
  if (res && typeof res === "object" && "error" in res) throw new Error((res as { error: string }).error);
  return res as T;
};

function newPostText(res: core.NewPostResult): string {
  switch (res.status) {
    case "scheduled":
      return `Scheduled (post ${res.postId}).${findingsText(res.findings)}`;
    case "published":
      return res.ok ? `Published now (post ${res.postId}).${res.note ? ` ${res.note}` : ""}` : `Published on some platforms only (post ${res.postId}).${res.note ? ` ${res.note}` : ""}`;
    case "confirm":
      return `Not published yet (post ${res.postId}). Please check these first:${findingsText(res.findings)}\nIf the user still wants it out now, call planner_publish_now with post_id, the caption, confirm=true and publish_anyway=true.`;
    case "blocked":
      return `It's on the planner (post ${res.postId}) but waits for a caption, because the caption has a mistake:${findingsText(res.findings)}`;
    case "error":
      throw new Error(res.message);
  }
}

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };
const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true };

export function registerUserPlannerTools(server: McpServer, user: User): void {
  server.registerTool(
    "planner_access",
    { title: "My Planner Access", description: "What you may do on the Planner right now (from your business portal) and your projects. Call this first.", inputSchema: {}, annotations: READ },
    async () => {
      try {
        const actor = await plannerActor(user);
        const { data } = await db.from("client_projects").select("name").in("id", actor.projectIds ?? []);
        const can = (f: Parameters<typeof actorCan>[1]) => (actorCan(actor, f) ? "yes" : "no");
        return ok(
          [
            `See the planner: ${can("planner")}`,
            `Upload graphics: ${can("uploads")}`,
            `Edit posts (caption, day and time, image, delete): ${can("edit_posts")}`,
            `Publish now: ${can("publish_posts")}`,
            `Projects: ${((data ?? []) as { name: string }[]).map((p) => p.name).join(", ") || "none"}`,
          ].join("\n")
        );
      } catch (error) {
        return fail(error);
      }
    }
  );

  server.registerTool(
    "planner_list_posts",
    {
      title: "List Planner Posts",
      description: "The project's planner posts (as the business portal shows them): id, day and time (Pakistan), status, kind, caption, and a picture link valid for an hour. Optionally only between two dates.",
      inputSchema: { project: projectArg, from: dateArg.optional(), to: dateArg.optional() },
      annotations: READ,
    },
    async (args: { project?: string; from?: string; to?: string }) => {
      try {
        const actor = await plannerActor(user);
        const project = await myProject(actor, args.project);
        const posts = unwrap(await core.listPosts(actor, project.id, { from: args.from, to: args.to }));
        if (!posts.length) return ok(`${project.name}: no posts${args.from || args.to ? " in that range" : ""}.`);
        const list = posts.map((p) => ({
          id: p.id,
          when: pkt(p.scheduled_at),
          status: STATUS[p.status] ?? p.status,
          kind: p.post_type ?? "post",
          caption: p.caption ? p.caption.slice(0, 500) : null,
          platforms: p.target_platforms ?? "all connected",
          file: p.original_filename,
          ...(p.review_note ? { what_to_change: p.review_note } : {}),
          image_url: p.imageUrl,
        }));
        return ok(`${project.name}: ${list.length} post${list.length === 1 ? "" : "s"}.\n${JSON.stringify(list, null, 1)}`, { project: project.name, posts: list });
      } catch (error) {
        return fail(error);
      }
    }
  );

  server.registerTool(
    "planner_upload_graphic",
    {
      title: "Upload A Graphic To The Planner",
      description: "Puts a final, approved picture on the planner for a day, waiting for its caption (Shoaib writes it unless you then use planner_change_caption). Needs \"Upload graphics\".",
      inputSchema: { project: projectArg, date: dateArg, note: z.string().max(1000).optional().describe("A note for Shoaib."), ...fileArgs },
      annotations: WRITE,
      _meta: { "openai/fileParams": ["file"] },
    },
    async (args: { project?: string; date: string; note?: string; file?: z.infer<typeof chatFileSchema>; url?: string }) => {
      try {
        const actor = await plannerActor(user);
        if (!actorCan(actor, "uploads")) throw new Error("Uploading isn't switched on for you.");
        const project = await myProject(actor, args.project);
        await limit(user, "change");
        const file = await storeFile(project.id, args, false);
        const res = await core.createUploads(actor, { projectId: project.id, date: args.date, note: args.note?.trim() || null, files: [file] });
        if ("error" in res) {
          await deleteObject(file.key).catch(() => undefined);
          throw new Error(res.error);
        }
        return ok(`On the planner for ${plannerDayLabel(dateToScheduledAt(args.date))} (post ${res.ids[0]}), waiting for a caption.`, { post_id: res.ids[0] });
      } catch (error) {
        return fail(error);
      }
    }
  );

  server.registerTool(
    "planner_add_post",
    {
      title: "Add A Post With Its Caption",
      description: "Adds a picture or video (MP4 or MOV, up to 100 MB) with the user's caption. A video goes out as a Reel on Facebook, Instagram, YouTube and TikTok where connected; LinkedIn and Google Business only get pictures. Schedules it (\"Edit posts\") or publishes it now (\"Publish now\"). The same checks as the portal run first. Publishing now needs confirm=true after the user says yes.",
      inputSchema: {
        project: projectArg,
        date: dateArg,
        time: timeArg.optional().describe("HH:MM Pakistan time; left out = 10:00."),
        caption: z.string().trim().min(1).max(2200),
        action: z.enum(["schedule", "publish"]),
        confirm: z.boolean().optional().describe("Needed (true) for action=publish."),
        ...fileArgs,
      },
      annotations: WRITE,
      _meta: { "openai/fileParams": ["file"] },
    },
    async (args: { project?: string; date: string; time?: string; caption: string; action: "schedule" | "publish"; confirm?: boolean; file?: z.infer<typeof chatFileSchema>; url?: string }) => {
      try {
        const actor = await plannerActor(user);
        const feature = args.action === "publish" ? "publish_posts" : "edit_posts";
        if (!actorCan(actor, feature)) throw new Error(args.action === "publish" ? "Publishing isn't switched on for you." : "Scheduling isn't switched on for you.");
        const project = await myProject(actor, args.project);
        if (args.action === "publish" && !args.confirm) return ok(`Not done yet. This publishes the post on ${project.name}'s connected accounts right now. Ask the user, then call again with confirm=true.`);
        await limit(user, args.action === "publish" ? "publish" : "change");
        const file = await storeFile(project.id, args, true);
        const res = await core.createPost(actor, { projectId: project.id, file, date: args.date, time: args.time ?? null, caption: args.caption, action: args.action });
        // Refused before a post existed: the file has nothing pointing at it.
        if (res.status === "error") {
          const { count } = await db.from("scheduled_posts").select("id", { count: "exact", head: true }).eq("media_key", file.key);
          if (!count) await deleteObject(file.key).catch(() => undefined);
        }
        return ok(newPostText(res));
      } catch (error) {
        return fail(error);
      }
    }
  );

  server.registerTool(
    "planner_change_caption",
    { title: "Change A Post's Caption", description: "Changes the caption of a post that hasn't gone out. Needs \"Edit posts\".", inputSchema: { post_id: postIdArg, caption: z.string().trim().min(1).max(2200) }, annotations: WRITE },
    async (args: { post_id: string; caption: string }) => {
      try {
        const actor = await plannerActor(user);
        await limit(user, "change");
        const res = unwrap(await core.updateCaption(actor, args.post_id, args.caption));
        return ok(`Caption saved.${findingsText(res.findings)}`);
      } catch (error) {
        return fail(error);
      }
    }
  );

  server.registerTool(
    "planner_change_time",
    { title: "Move A Post", description: "Moves a post that hasn't gone out to another day and time (Pakistan time, still ahead). Needs \"Edit posts\".", inputSchema: { post_id: postIdArg, date: dateArg, time: timeArg }, annotations: WRITE },
    async (args: { post_id: string; date: string; time: string }) => {
      try {
        const actor = await plannerActor(user);
        await limit(user, "change");
        unwrap(await core.setPostTime(actor, args.post_id, args.date, args.time));
        return ok(`Moved to ${args.date} ${args.time} (Pakistan time).`);
      } catch (error) {
        return fail(error);
      }
    }
  );

  server.registerTool(
    "planner_change_image",
    {
      title: "Change A Post's Picture",
      description: "Swaps the picture or video of a post that hasn't gone out; caption, day and time stay. With \"Edit posts\" any such post; with only \"Upload graphics\", the corrected picture for one of your uploads marked \"needs changes\".",
      inputSchema: { post_id: postIdArg, ...fileArgs },
      annotations: WRITE,
      _meta: { "openai/fileParams": ["file"] },
    },
    async (args: { post_id: string; file?: z.infer<typeof chatFileSchema>; url?: string }) => {
      try {
        const actor = await plannerActor(user);
        const edit = actorCan(actor, "edit_posts");
        if (!edit && !actorCan(actor, "uploads")) throw new Error("Editing posts isn't switched on for you.");
        const { data: post } = await db.from("scheduled_posts").select("project_id").eq("id", args.post_id).maybeSingle();
        if (!post || !(await core.actorProject(actor, post.project_id as string))) throw new Error("Post not found.");
        await limit(user, "change");
        const file = await storeFile(post.project_id as string, args, edit);
        const res = edit ? await core.replacePostFile(actor, args.post_id, file.key, file.name) : await core.replaceUpload(actor, args.post_id, file);
        if ("error" in res) {
          await deleteObject(file.key).catch(() => undefined);
          throw new Error(res.error);
        }
        const notes = "notes" in res ? (res.notes as string[]) : [];
        return ok(`Picture changed.${notes.length ? ` ${notes.join(" ")}` : ""}`);
      } catch (error) {
        return fail(error);
      }
    }
  );

  server.registerTool(
    "planner_delete_post",
    {
      title: "Delete A Post",
      description: "Deletes a post that hasn't gone out (\"Edit posts\"), or takes back your own upload still waiting for a caption (\"Upload graphics\"). Without confirm=true it only says what would be deleted.",
      inputSchema: { post_id: postIdArg, confirm: z.boolean().optional() },
      annotations: DESTRUCTIVE,
    },
    async (args: { post_id: string; confirm?: boolean }) => {
      try {
        const actor = await plannerActor(user);
        const edit = actorCan(actor, "edit_posts");
        if (!edit && !actorCan(actor, "uploads")) throw new Error("Editing posts isn't switched on for you.");
        const { data: post } = await db.from("scheduled_posts").select("project_id, original_filename, scheduled_at, status").eq("id", args.post_id).maybeSingle();
        if (!post || !(await core.actorProject(actor, post.project_id as string))) throw new Error("Post not found.");
        if (!args.confirm) return ok(`Not deleted yet. This removes ${post.original_filename} (${pkt(post.scheduled_at as string | null)}, ${STATUS[post.status as string] ?? post.status}) for good, and Shoaib is told. Ask the user, then call again with confirm=true.`);
        await limit(user, "change");
        unwrap(edit ? await core.deletePost(actor, args.post_id) : await core.deleteUpload(actor, args.post_id));
        return ok("Deleted.");
      } catch (error) {
        return fail(error);
      }
    }
  );

  server.registerTool(
    "planner_publish_now",
    {
      title: "Publish A Post Now",
      description: "Sends a scheduled post out now, after the same checks as the portal. Without confirm=true it only says what would happen. If the checks ask for a look first, call again with confirm=true and publish_anyway=true once the user agrees. For a new post that waited for this (planner_add_post said so), pass its caption too.",
      inputSchema: { post_id: postIdArg, confirm: z.boolean().optional(), publish_anyway: z.boolean().optional(), caption: z.string().trim().min(1).max(2200).optional() },
      annotations: DESTRUCTIVE,
    },
    async (args: { post_id: string; confirm?: boolean; publish_anyway?: boolean; caption?: string }) => {
      try {
        const actor = await plannerActor(user);
        if (!actorCan(actor, "publish_posts")) throw new Error("Publishing isn't switched on for you.");
        const { data: post } = await db.from("scheduled_posts").select("project_id, original_filename, scheduled_at").eq("id", args.post_id).maybeSingle();
        if (!post || !(await core.actorProject(actor, post.project_id as string))) throw new Error("Post not found.");
        if (!args.confirm) return ok(`Not published yet. This sends ${post.original_filename} (planned for ${pkt(post.scheduled_at as string | null)}) out now on its accounts. Ask the user, then call again with confirm=true.`);
        await limit(user, "publish");
        // A new post that came back "check these first": only once the user agreed to publish anyway.
        if (args.caption) {
          if (!args.publish_anyway) return ok("Not published. For a new post that waited for checks, call again with the caption, confirm=true and publish_anyway=true once the user agrees.");
          return ok(newPostText(await core.confirmNewPost(actor, args.post_id, args.caption)));
        }
        const res = await core.publishPostNow(actor, args.post_id, Boolean(args.publish_anyway));
        switch (res.status) {
          case "published":
            return ok(res.ok ? `Published.${res.note ? ` ${res.note}` : ""}` : `Published on some platforms only.${res.note ? ` ${res.note}` : ""}`);
          case "confirm":
            return ok(`Not published. Please check these first:${findingsText(res.findings)}\nIf the user still wants it out, call again with confirm=true and publish_anyway=true.`);
          case "blocked":
            return ok(`Not published. These must be fixed first:${findingsText(res.findings)}`);
          case "error":
            throw new Error(res.message);
        }
      } catch (error) {
        return fail(error);
      }
    }
  );
}
