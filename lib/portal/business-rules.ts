import { z } from "zod";

// The pure part of "Add business" in the portal, so it is tested on its own.

/** Businesses a client can reach by adding them in the portal, the ones Shoaib made included. */
export const MAX_BUSINESSES = 5;

const name = z
  .string()
  .transform((s) => s.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim())
  .pipe(z.string().min(2, "Enter the business name.").max(80, "Keep the name under 80 characters."));

const website = z
  .string()
  .trim()
  .max(200, "That website address is too long.")
  .transform((s) => (s && !/^[a-z][a-z0-9+.-]*:/i.test(s) ? `https://${s}` : s))
  .refine((s) => {
    if (!s) return true;
    if (!URL.canParse(s)) return false;
    const url = new URL(s);
    return /^https?:$/.test(url.protocol) && url.hostname.includes(".") && !url.username;
  }, "That website address doesn't look right.");

const schema = z.object({ name, website });

/** What to save, or why it can't be added. `existing`: names of the client's businesses. */
export function checkNewBusiness(input: unknown, existing: string[]): { name: string; website: string } | { error: string } {
  if (existing.length >= MAX_BUSINESSES) return { error: `You have ${existing.length} businesses, which is the most you can add here. Ask me if you need another.` };
  const parsed = schema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "That couldn't be read." };
  if (existing.some((n) => n.trim().toLowerCase() === parsed.data.name.toLowerCase())) return { error: "You already have a business with that name." };
  return parsed.data;
}
