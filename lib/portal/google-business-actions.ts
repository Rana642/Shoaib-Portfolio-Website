"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { can, getPortalUser } from "./auth";
import { disconnectPortalGbp, selectPortalGbpLocation } from "./google-business";

/** The "Google Business" screen's actions; the rules live in ./google-business.ts. */

type Result = { ok: true } | { error: string };

async function run(projectId: string, work: (ctx: NonNullable<Awaited<ReturnType<typeof getPortalUser>>>) => Promise<void>): Promise<Result> {
  const ctx = await getPortalUser();
  if (!ctx || !can(ctx, "google_business")) return { error: "Connecting Google Business isn't switched on for you." };
  if (!z.string().uuid().safeParse(projectId).success) return { error: "That business couldn't be read." };
  try {
    await work(ctx);
  } catch (error) {
    return { error: error instanceof Error ? error.message : "That didn't work. Please try again." };
  }
  revalidatePath("/portal/google-business");
  return { ok: true };
}

export async function portalSelectGbpLocation(projectId: string, location: string): Promise<Result> {
  if (!/^locations\/\d{1,30}$/.test(location)) return { error: "Choose a Business Profile." };
  return run(projectId, (ctx) => selectPortalGbpLocation(ctx, projectId, location));
}

export async function portalDisconnectGbp(projectId: string): Promise<Result> {
  return run(projectId, (ctx) => disconnectPortalGbp(ctx, projectId));
}
