"use server";

import type { z } from "zod";
import { getPortalUser } from "@/lib/portal/auth";
import type { PlannerActor } from "@/lib/portal/planner-access";
import * as core from "@/lib/portal/planner-core";

// Client-portal uploads: final, approved graphics go straight onto the
// planner as ordinary 'pending_caption' posts. The rules live in
// lib/portal/planner-core.ts, shared with the user MCP.

const SIGNED_OUT = "Your session has ended — sign in again.";

async function actor(): Promise<PlannerActor | null> {
  const ctx = await getPortalUser();
  return ctx ? { clientId: ctx.clientId, features: ctx.features, projectIds: ctx.projectIds, email: ctx.user.email ?? "client", via: "portal" } : null;
}

/** Turns uploaded files into planner posts; Shoaib hears about them in the session's upload report. */
export async function createPortalUploads(input: z.input<typeof core.uploadSchema>) {
  const parsed = core.uploadSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Those uploads couldn't be read." };
  const a = await actor();
  if (!a) return { error: SIGNED_OUT };
  const res = await core.createUploads(a, parsed.data);
  return "error" in res ? res : { ok: true as const, created: res.created, repeats: res.repeats };
}

/** A client can take back their own upload while it's still waiting for a caption (or needs changes). */
export async function deletePortalUpload(postId: string) {
  const a = await actor();
  return a ? core.deleteUpload(a, postId) : { error: SIGNED_OUT };
}

/** The corrected image for a post marked "needs changes". */
export async function replacePortalUpload(input: { postId: string; file: { key: string; name: string } }) {
  const a = await actor();
  if (!a) return { error: SIGNED_OUT };
  if (!input || typeof input.postId !== "string" || !input.file || typeof input.file.key !== "string" || typeof input.file.name !== "string" || input.file.name.length > 300 || input.file.key.length > 512) return { error: "That image couldn't be read." };
  return core.replaceUpload(a, input.postId, input.file);
}
