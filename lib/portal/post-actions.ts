"use server";

import { getPortalUser, type PortalContext } from "@/lib/portal/auth";
import type { PlannerActor } from "@/lib/portal/planner-access";
import * as core from "@/lib/portal/planner-core";
import type { PublishNowResult } from "@/lib/social-publish-now";
import type { Finding } from "@/lib/post-preflight-checks";

/**
 * The client portal fixing its own planner (Shoaib, 2026-11-10): edit a
 * caption, move the day/time, delete ("Edit posts"), and publish now
 * ("Publish now"). The rules live in lib/portal/planner-core.ts, shared with
 * the user MCP; here only the signed-in portal user is worked out.
 */

const SIGNED_OUT = "Your session has ended. Sign in again.";

const actorOf = (ctx: PortalContext): PlannerActor => ({ clientId: ctx.clientId, features: ctx.features, projectIds: ctx.projectIds, email: ctx.user.email ?? "client", via: "portal" });

async function actor(): Promise<PlannerActor | null> {
  const ctx = await getPortalUser();
  return ctx ? actorOf(ctx) : null;
}

export async function portalUpdateCaption(postId: string, caption: string): Promise<{ ok: true; findings: Finding[] } | { error: string }> {
  const a = await actor();
  return a ? core.updateCaption(a, postId, caption) : { error: SIGNED_OUT };
}

export async function portalSetPostTime(postId: string, date: string, time: string): Promise<{ ok: true } | { error: string }> {
  const a = await actor();
  return a ? core.setPostTime(a, postId, date, time) : { error: SIGNED_OUT };
}

export async function portalDeletePost(postId: string): Promise<{ ok: true } | { error: string }> {
  const a = await actor();
  return a ? core.deletePost(a, postId) : { error: SIGNED_OUT };
}

export async function portalPublishNow(postId: string, confirmChecks = false): Promise<PublishNowResult> {
  const a = await actor();
  return a ? core.publishPostNow(a, postId, confirmChecks) : { status: "error", message: SIGNED_OUT };
}

export async function portalDownloadUrl(postId: string): Promise<{ url: string } | { error: string }> {
  const a = await actor();
  return a ? core.postDownloadUrl(a, postId) : { error: SIGNED_OUT };
}

export async function portalReplacePostFile(postId: string, key: string, name: string): Promise<{ ok: true; notes: string[] } | { error: string }> {
  const a = await actor();
  return a ? core.replacePostFile(a, postId, key, name) : { error: SIGNED_OUT };
}

export type PortalNewPostResult = core.NewPostResult;

export async function portalCreatePost(input: { projectId: string; file: { key: string; name: string }; date: string; time?: string | null; caption: string; action: "schedule" | "publish" }): Promise<PortalNewPostResult> {
  // Read the input before the session, as before: a bad form says what is wrong.
  const parsed = core.newPostSchema.safeParse(input);
  if (!parsed.success) return { status: "error", message: parsed.error.issues[0]?.message ?? "That post couldn't be read." };
  const a = await actor();
  return a ? core.createPost(a, parsed.data) : { status: "error", message: SIGNED_OUT };
}

export async function portalConfirmNewPost(postId: string, caption: string): Promise<PortalNewPostResult> {
  const a = await actor();
  return a ? core.confirmNewPost(a, postId, caption) : { status: "error", message: SIGNED_OUT };
}
