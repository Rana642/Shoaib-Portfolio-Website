"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { can, getPortalUser, type PortalContext } from "./auth";
import { disconnectPortalFacebook, discoverPortalFacebook, importPortalFacebook, removePortalFacebookAccount, type PortalPageChoice } from "./facebook";

/** The "Facebook and Instagram" screen's actions; the rules live in ./facebook.ts. */

async function run<T extends object>(fallback: string, work: (ctx: PortalContext) => Promise<T>): Promise<T | { error: string }> {
  const ctx = await getPortalUser();
  if (!ctx || !can(ctx, "facebook")) return { error: "Connecting Facebook isn't switched on for you." };
  try {
    return await work(ctx);
  } catch (error) {
    return { error: error instanceof Error ? error.message : fallback };
  }
}

export async function portalFacebookChoices(): Promise<{ pages: PortalPageChoice[] } | { error: string }> {
  return run("Couldn't load your Pages.", async (ctx) => ({ pages: await discoverPortalFacebook(ctx) }));
}

const picksSchema = z.array(z.object({ pageId: z.string().regex(/^\d{1,30}$/), projectId: z.string().uuid() })).max(50);

export async function portalImportFacebook(picks: z.input<typeof picksSchema>): Promise<{ ok: true; added: number } | { error: string }> {
  const parsed = picksSchema.safeParse(picks);
  if (!parsed.success) return { error: "That choice couldn't be read." };
  return run("Couldn't add those Pages.", async (ctx) => {
    const added = await importPortalFacebook(ctx, parsed.data);
    revalidatePath("/portal/facebook");
    return { ok: true as const, added };
  });
}

export async function portalRemoveFacebookAccount(accountId: string): Promise<{ ok: true } | { error: string }> {
  if (!z.string().uuid().safeParse(accountId).success) return { error: "That account couldn't be read." };
  return run("Couldn't remove that account.", async (ctx) => {
    await removePortalFacebookAccount(ctx, accountId);
    revalidatePath("/portal/facebook");
    return { ok: true as const };
  });
}

export async function portalDisconnectFacebook(): Promise<{ ok: true } | { error: string }> {
  return run("Couldn't remove the Facebook login.", async (ctx) => {
    await disconnectPortalFacebook(ctx);
    revalidatePath("/portal/facebook");
    return { ok: true as const };
  });
}
