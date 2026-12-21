"use server";

import { after } from "next/server";
import { db } from "@/lib/dashboard/db";
import { rateLimit } from "@/lib/rate-limit";
import { fromEmail, isResendConfigured, resend, toEmail } from "@/lib/resend";
import { setActiveProject } from "./active-project-actions";
import { can, getPortalUser, type PortalContext } from "./auth";
import { checkNewBusiness } from "./business-rules";

/** An Owner adds a business of theirs. There is no delete here: a business
 *  takes its posts and accounts with it, so that stays with Shoaib. */
export async function addBusiness(input: { name: string; website: string }): Promise<{ ok: true; name: string } | { error: string }> {
  const ctx = await getPortalUser();
  if (!ctx || ctx.role !== "owner" || !can(ctx, "businesses")) return { error: "Adding a business isn't switched on for you." };

  const { data: existing, error: readError } = await db.from("client_projects").select("id, name").eq("client_id", ctx.clientId);
  if (readError) return { error: "Couldn't check your businesses. Please try again." };
  const business = checkNewBusiness(input, existing.map((p) => p.name as string));
  if ("error" in business) return business;
  if (!(await rateLimit(`portal-add-business:${ctx.clientId}`, 10, 86_400))) return { error: "That's a lot of new businesses in one day. Please try again tomorrow." };

  const by = ctx.user.email ?? "the portal";
  const { data: created, error } = await db
    .from("client_projects")
    .insert({
      client_id: ctx.clientId,
      name: business.name,
      notes: [business.website && `Website: ${business.website}`, `Added in the portal by ${by}`].filter(Boolean).join("\n"),
      sort_order: existing.length,
    })
    .select("id")
    .single();
  if (error) return { error: "Couldn't add the business. Please try again." };

  const chatAccess = await shareWithTheirAssistant(ctx, created.id as string, existing.map((p) => p.id as string));
  after(() => tellShoaib(ctx, business, by, chatAccess));
  // The portal opens on the new business, so the accounts connected next go onto it.
  await setActiveProject(created.id as string);
  return { ok: true, name: business.name };
}

/** If this Owner already works from Claude or ChatGPT (the user MCP) on this
 *  client's businesses, the new one joins them. Never gives anyone access they didn't have. */
async function shareWithTheirAssistant(ctx: PortalContext, projectId: string, clientProjects: string[]): Promise<"added" | "none" | "failed"> {
  const email = ctx.user.email?.toLowerCase();
  if (!email) return "none";
  const { data: user, error } = await db.from("mcp_users").select("id, project_ids").eq("email", email).eq("is_active", true).maybeSingle();
  if (error) return "failed";
  const ids = (user?.project_ids ?? []) as string[];
  if (!user || !ids.some((id) => clientProjects.includes(id))) return "none";
  const saved = await db.from("mcp_users").update({ project_ids: [...new Set([...ids, projectId])] }).eq("id", user.id);
  return saved.error ? "failed" : "added";
}

async function tellShoaib(ctx: PortalContext, business: { name: string; website: string }, by: string, chatAccess: "added" | "none" | "failed") {
  if (!isResendConfigured) return;
  const { data: client } = await db.from("clients").select("name").eq("id", ctx.clientId).maybeSingle();
  const chat = {
    added: "Their Claude/ChatGPT access now includes it.",
    none: "They have no Claude/ChatGPT access on their businesses, so nothing changed there.",
    failed: "Their Claude/ChatGPT access could NOT be updated. Add this business to it by hand.",
  }[chatAccess];
  await resend.emails
    .send({
      from: fromEmail,
      to: toEmail,
      subject: `${client?.name ?? "A client"} added a business: ${business.name}`,
      text: `${by} added "${business.name}" in the portal.\nWebsite: ${business.website || "not given"}\n\n${chat}`,
    })
    .catch((e: unknown) => console.error("[portal] new business notice failed:", e));
}
