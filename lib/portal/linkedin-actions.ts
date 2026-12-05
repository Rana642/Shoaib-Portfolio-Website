"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { can, getPortalUser } from "./auth";
import {
  disconnectPortalLinkedIn,
  discoverPortalLinkedIn,
  importPortalLinkedIn,
  removePortalLinkedInPage,
  type PortalOrgChoice,
} from "./linkedin";

/** The "Connect LinkedIn Pages" screen's actions; the rules live in ./linkedin.ts. */

const NOT_ALLOWED = "Connecting LinkedIn isn't switched on for you.";

async function ctxWithLinkedIn() {
  const ctx = await getPortalUser();
  return ctx && can(ctx, "linkedin") ? ctx : null;
}

const message = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);

export async function portalLinkedInChoices(): Promise<{ orgs: PortalOrgChoice[] } | { error: string }> {
  const ctx = await ctxWithLinkedIn();
  if (!ctx) return { error: NOT_ALLOWED };
  try {
    return { orgs: await discoverPortalLinkedIn(ctx) };
  } catch (error) {
    return { error: message(error, "Couldn't load your LinkedIn Pages.") };
  }
}

const picksSchema = z
  .array(z.object({ urn: z.string().startsWith("urn:li:organization:").max(100), name: z.string().max(300), projectId: z.string().uuid() }))
  .max(50);

export async function portalImportLinkedIn(picks: z.input<typeof picksSchema>): Promise<{ ok: true; added: number } | { error: string }> {
  const ctx = await ctxWithLinkedIn();
  if (!ctx) return { error: NOT_ALLOWED };
  const parsed = picksSchema.safeParse(picks);
  if (!parsed.success) return { error: "That choice couldn't be read." };
  try {
    const added = await importPortalLinkedIn(ctx, parsed.data);
    revalidatePath("/portal/linkedin");
    return { ok: true, added };
  } catch (error) {
    return { error: message(error, "Couldn't add those Pages.") };
  }
}

export async function portalRemoveLinkedInPage(accountId: string): Promise<{ ok: true } | { error: string }> {
  const ctx = await ctxWithLinkedIn();
  if (!ctx) return { error: NOT_ALLOWED };
  if (!z.string().uuid().safeParse(accountId).success) return { error: "That Page couldn't be read." };
  try {
    await removePortalLinkedInPage(ctx, accountId);
    revalidatePath("/portal/linkedin");
    return { ok: true };
  } catch (error) {
    return { error: message(error, "Couldn't remove that Page.") };
  }
}

export async function portalDisconnectLinkedIn(): Promise<{ ok: true } | { error: string }> {
  const ctx = await ctxWithLinkedIn();
  if (!ctx) return { error: NOT_ALLOWED };
  try {
    await disconnectPortalLinkedIn(ctx);
    revalidatePath("/portal/linkedin");
    return { ok: true };
  } catch (error) {
    return { error: message(error, "Couldn't remove the LinkedIn login.") };
  }
}
