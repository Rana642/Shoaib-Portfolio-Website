"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getAdminUser } from "../auth";
import { createPinterestBoard, listPinterestBoards, savePinterestSettings, type PinterestBoard } from "../../social-pinterest";

async function assertAuthed() {
  if (!(await getAdminUser())) redirect("/dashboard/login");
}

const fail = (error: unknown) => ({ error: error instanceof Error ? error.message : "Something went wrong with Pinterest." });

export async function getPinterestBoards(accountId: string): Promise<{ boards: PinterestBoard[] } | { error: string }> {
  await assertAuthed();
  try {
    return { boards: await listPinterestBoards(accountId) };
  } catch (error) {
    return fail(error);
  }
}

export async function addPinterestBoard(accountId: string, name: string): Promise<{ board: PinterestBoard } | { error: string }> {
  await assertAuthed();
  const parsed = z.string().trim().min(1).max(50).safeParse(name);
  if (!parsed.success) return { error: "Give the board a name (up to 50 letters)." };
  try {
    return { board: await createPinterestBoard(accountId, parsed.data) };
  } catch (error) {
    return fail(error);
  }
}

const settingsSchema = z.object({
  id: z.string().regex(/^\d+$/),
  name: z.string().min(1).max(200),
  link: z.union([z.literal(""), z.string().regex(/^https?:\/\/\S+\.\S+$/).max(2048)]),
});

export async function setPinterestBoard(accountId: string, board: PinterestBoard, link: string): Promise<{ ok: true } | { error: string }> {
  await assertAuthed();
  const parsed = settingsSchema.safeParse({ ...board, link: link.trim() });
  if (!parsed.success) return { error: "Choose a board, and give the link in full (https://…) or leave it empty." };
  try {
    await savePinterestSettings(accountId, { id: parsed.data.id, name: parsed.data.name }, parsed.data.link || null);
    revalidatePath("/dashboard/social");
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}
