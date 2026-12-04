import "server-only";
import { db } from "./dashboard/db";
import { fromEmail, isResendConfigured, resend, toEmail } from "./resend";

/**
 * Client collaboration (Shoaib, 2026-12-03): a client works with his own Claude
 * on HIS projects through the user MCP, and Shoaib answers through the admin
 * MCP or the dashboard (/dashboard/collab). Shared data layer for both sides:
 * tasks, fact checks, approval / document requests and messages. Every call
 * takes a project id that the caller has already checked; nothing here looks
 * across projects on its own.
 */

export const TASK_STATUSES = ["todo", "doing", "blocked", "done", "dropped"] as const;
export const TASK_OWNERS = ["shoaib", "client", "both"] as const;
export const VERDICTS = ["verified", "wrong", "unsure"] as const;
export const REQUEST_KINDS = ["approval", "document"] as const;
export const ANSWERS = ["approved", "changes", "rejected", "sent"] as const;

export type TaskStatus = (typeof TASK_STATUSES)[number];
export type Side = "shoaib" | "client";

export type Task = {
  id: string;
  project_id: string;
  title: string;
  details: string | null;
  status: TaskStatus;
  owner: (typeof TASK_OWNERS)[number];
  due_date: string | null;
  progress_note: string | null;
  created_by: string;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
  done_at: string | null;
};
export type Request = {
  id: string;
  project_id: string;
  kind: (typeof REQUEST_KINDS)[number];
  title: string;
  details: string | null;
  link: string | null;
  status: string;
  response: string | null;
  asset_ids: string[];
  created_by: string;
  responded_by: string | null;
  created_at: string;
  responded_at: string | null;
};
export type Message = { id: string; project_id: string; sender: Side; sender_email: string; body: string; created_at: string; read_at: string | null };
export type FactCheck = {
  id: string;
  project_id: string;
  doc_type: string | null;
  slug: string | null;
  claim: string;
  verdict: (typeof VERDICTS)[number];
  correct_value: string | null;
  evidence: string | null;
  source_url: string | null;
  checked_by: string;
  created_at: string;
};

const must = <T>(r: { data: T | null; error: { message: string } | null }): T => {
  if (r.error) throw new Error(r.error.message);
  return r.data as T;
};
const now = () => new Date().toISOString();

// ── tasks ─────────────────────────────────────────────────────────

export async function listTasks(projectIds: string[], opts: { includeClosed?: boolean } = {}): Promise<Task[]> {
  let q = db.from("collab_tasks").select("*").in("project_id", projectIds).order("updated_at", { ascending: false }).limit(200);
  if (!opts.includeClosed) q = q.in("status", ["todo", "doing", "blocked"]);
  return must(await q) as Task[];
}

export async function addTask(input: { projectId: string; title: string; details?: string; owner?: Task["owner"]; dueDate?: string; by: string }): Promise<Task> {
  return must(
    await db
      .from("collab_tasks")
      .insert({ project_id: input.projectId, title: input.title, details: input.details ?? null, owner: input.owner ?? "shoaib", due_date: input.dueDate ?? null, created_by: input.by })
      .select("*")
      .single()
  ) as Task;
}

/** Updates a task of one of `projectIds` (the check that keeps a client inside his projects). */
export async function updateTask(
  projectIds: string[],
  id: string,
  patch: { title?: string; details?: string; status?: TaskStatus; owner?: Task["owner"]; dueDate?: string | null; progressNote?: string },
  by: string
): Promise<Task> {
  const row: Record<string, unknown> = { updated_by: by, updated_at: now() };
  if (patch.title !== undefined) row.title = patch.title;
  if (patch.details !== undefined) row.details = patch.details;
  if (patch.owner !== undefined) row.owner = patch.owner;
  if (patch.dueDate !== undefined) row.due_date = patch.dueDate;
  if (patch.progressNote !== undefined) row.progress_note = patch.progressNote;
  if (patch.status !== undefined) {
    row.status = patch.status;
    row.done_at = patch.status === "done" ? now() : null;
  }
  const data = must(await db.from("collab_tasks").update(row).eq("id", id).in("project_id", projectIds).select("*")) as Task[];
  if (!data.length) throw new Error("No such task in your projects.");
  return data[0];
}

// ── fact checks ──────────────────────────────────────────────────

export async function addFactCheck(input: {
  projectId: string;
  claim: string;
  verdict: FactCheck["verdict"];
  correctValue?: string;
  evidence?: string;
  sourceUrl?: string;
  docType?: string;
  slug?: string;
  by: string;
}): Promise<FactCheck> {
  return must(
    await db
      .from("collab_fact_checks")
      .insert({
        project_id: input.projectId,
        claim: input.claim,
        verdict: input.verdict,
        correct_value: input.correctValue ?? null,
        evidence: input.evidence ?? null,
        source_url: input.sourceUrl ?? null,
        doc_type: input.docType ?? null,
        slug: input.slug ?? null,
        checked_by: input.by,
      })
      .select("*")
      .single()
  ) as FactCheck;
}

export async function listFactChecks(projectIds: string[], opts: { verdict?: FactCheck["verdict"]; limit?: number } = {}): Promise<FactCheck[]> {
  let q = db.from("collab_fact_checks").select("*").in("project_id", projectIds).order("created_at", { ascending: false }).limit(opts.limit ?? 100);
  if (opts.verdict) q = q.eq("verdict", opts.verdict);
  return must(await q) as FactCheck[];
}

// ── requests ─────────────────────────────────────────────────────

export async function createRequest(input: { projectId: string; kind: Request["kind"]; title: string; details?: string; link?: string; by: string }): Promise<Request> {
  return must(
    await db
      .from("collab_requests")
      .insert({ project_id: input.projectId, kind: input.kind, title: input.title, details: input.details ?? null, link: input.link ?? null, created_by: input.by })
      .select("*")
      .single()
  ) as Request;
}

export async function listRequests(projectIds: string[], opts: { openOnly?: boolean } = {}): Promise<Request[]> {
  let q = db.from("collab_requests").select("*").in("project_id", projectIds).order("created_at", { ascending: false }).limit(100);
  if (opts.openOnly) q = q.eq("status", "open");
  return must(await q) as Request[];
}

export async function answerRequest(
  projectIds: string[],
  id: string,
  input: { answer: (typeof ANSWERS)[number]; response?: string; assetIds?: string[]; by: string }
): Promise<Request> {
  const existing = must(await db.from("collab_requests").select("*").eq("id", id).in("project_id", projectIds).maybeSingle()) as Request | null;
  if (!existing) throw new Error("No such request in your projects.");
  if (existing.status !== "open") throw new Error(`This request is already ${existing.status}.`);
  if (existing.kind === "approval" && input.answer === "sent") throw new Error("An approval is answered with approved, changes or rejected.");
  if (existing.kind === "document" && input.answer !== "sent" && input.answer !== "rejected") throw new Error("A document request is answered with sent (after uploading) or rejected.");
  const assetIds = input.assetIds ?? [];
  if (assetIds.length) {
    const own = must(await db.from("project_assets").select("id").in("id", assetIds).eq("project_id", existing.project_id)) as { id: string }[];
    if (own.length !== assetIds.length) throw new Error("Some files are not in this project.");
  }
  const data = must(
    await db
      .from("collab_requests")
      .update({ status: input.answer, response: input.response ?? null, asset_ids: assetIds, responded_by: input.by, responded_at: now() })
      .eq("id", id)
      .eq("status", "open")
      .select("*")
  ) as Request[];
  if (!data.length) throw new Error("This request was just answered by someone else.");
  return data[0];
}

export async function cancelRequest(id: string): Promise<Request> {
  const data = must(await db.from("collab_requests").update({ status: "cancelled" }).eq("id", id).eq("status", "open").select("*")) as Request[];
  if (!data.length) throw new Error("No open request with that id.");
  return data[0];
}

// ── messages ─────────────────────────────────────────────────────

export async function sendMessage(input: { projectId: string; sender: Side; email: string; body: string }): Promise<Message> {
  return must(
    await db.from("collab_messages").insert({ project_id: input.projectId, sender: input.sender, sender_email: input.email, body: input.body }).select("*").single()
  ) as Message;
}

/** The thread (newest last). Marks the other side's messages as read by `reader`. */
export async function readMessages(projectIds: string[], reader: Side, limit = 50): Promise<Message[]> {
  const rows = must(await db.from("collab_messages").select("*").in("project_id", projectIds).order("created_at", { ascending: false }).limit(limit)) as Message[];
  const unread = rows.filter((m) => m.sender !== reader && !m.read_at).map((m) => m.id);
  if (unread.length) await db.from("collab_messages").update({ read_at: now() }).in("id", unread);
  return rows.reverse();
}

// ── inbox (what needs the other side) ────────────────────────────

export async function inbox(projectIds: string[], side: Side) {
  const [msgs, reqs, tasks] = await Promise.all([
    db.from("collab_messages").select("*").in("project_id", projectIds).neq("sender", side).is("read_at", null).order("created_at"),
    db.from("collab_requests").select("*").in("project_id", projectIds).order("created_at", { ascending: false }).limit(100),
    db.from("collab_tasks").select("*").in("project_id", projectIds).in("status", ["todo", "doing", "blocked"]).order("updated_at", { ascending: false }),
  ]);
  const requests = (must(reqs) as Request[]).filter((r) =>
    side === "client" ? r.status === "open" : r.status !== "open" && r.status !== "cancelled" && r.responded_at && Date.now() - new Date(r.responded_at).getTime() < 14 * 864e5
  );
  const openTasks = (must(tasks) as Task[]).filter((t) => (side === "client" ? t.owner !== "shoaib" : t.owner !== "client"));
  return { unreadMessages: must(msgs) as Message[], requests, openTasks };
}

// ── labels + notifications ───────────────────────────────────────

export async function projectNames(ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const rows = must(await db.from("client_projects").select("id, name").in("id", ids)) as { id: string; name: string }[];
  return new Map(rows.map((r) => [r.id, r.name]));
}

/** Best-effort email; never throws (the action itself already succeeded). */
async function email(to: string | string[], subject: string, text: string): Promise<void> {
  if (!isResendConfigured) return;
  try {
    const { error } = await resend.emails.send({ from: fromEmail, to, subject, text });
    if (error) console.error("[collab] email failed", error.message);
  } catch (e) {
    console.error("[collab] email failed", e instanceof Error ? e.message : e);
  }
}

/** Tells Shoaib that a client did something on a project. */
export async function notifyShoaib(projectId: string, who: string, what: string): Promise<void> {
  const name = (await projectNames([projectId])).get(projectId) ?? "a project";
  await email(toEmail, `[${name}] ${what.split("\n")[0].slice(0, 90)}`, `${who} on ${name}:\n\n${what}\n\nOpen: https://admin.adsbyshoaib.com/dashboard/collab`);
}

/** Tells the client(s) of a project (active user-MCP people with the collab group) that Shoaib needs them. */
export async function notifyClients(projectId: string, what: string): Promise<void> {
  const { data } = await db.from("mcp_users").select("email, groups, project_ids, is_active").eq("is_active", true).contains("project_ids", [projectId]);
  const to = ((data ?? []) as { email: string; groups: string[] }[]).filter((u) => u.groups.includes("collab")).map((u) => u.email);
  if (!to.length) return;
  const name = (await projectNames([projectId])).get(projectId) ?? "your project";
  await email(to, `[${name}] ${what.split("\n")[0].slice(0, 90)}`, `Shoaib Nabi Noor (Ads by Shoaib) on ${name}:\n\n${what}\n\nAsk your Claude: "Check my inbox from Ads by Shoaib".`);
}
