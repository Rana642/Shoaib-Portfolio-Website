import "server-only";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { db } from "./dashboard/db";
import {
  REQUEST_KINDS,
  TASK_OWNERS,
  TASK_STATUSES,
  VERDICTS,
  addTask,
  cancelRequest,
  createRequest,
  inbox,
  listFactChecks,
  listRequests,
  listTasks,
  notifyClients,
  projectNames,
  readMessages,
  sendMessage,
  updateTask,
} from "./collab";

/**
 * ADMIN side of client collaboration (registered on the admin MCP only):
 * Shoaib reads what clients did and asks / answers them. A request or a
 * message emails the client, so those need confirm=true.
 */

const OWNER_EMAIL = "shoaib.nabi.noor@gmail.com";
const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const fail = (e: unknown) => ({ content: [{ type: "text" as const, text: `Error: ${e instanceof Error ? e.message : String(e)}` }], isError: true });

type ProjectRow = { id: string; name: string; clients: { name: string } | { name: string }[] | null };
const labelOf = (p: ProjectRow) => `${(Array.isArray(p.clients) ? p.clients[0]?.name : p.clients?.name) ?? "?"} — ${p.name}`;

async function allProjects(): Promise<ProjectRow[]> {
  const { data, error } = await db.from("client_projects").select("id, name, clients(name)");
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as ProjectRow[];
}

async function findProject(name: string): Promise<ProjectRow> {
  const rows = await allProjects();
  const needle = name.toLowerCase().trim();
  const exact = rows.filter((p) => p.name.toLowerCase() === needle || labelOf(p).toLowerCase() === needle);
  const found = exact.length ? exact : rows.filter((p) => labelOf(p).toLowerCase().includes(needle));
  if (found.length !== 1) throw new Error(found.length ? `"${name}" matches several projects: ${found.map(labelOf).join(", ")}.` : `No project matches "${name}".`);
  return found[0];
}

/** Projects to look at: one, or every project that has an active collab user. */
async function scope(name?: string): Promise<string[]> {
  if (name) return [(await findProject(name)).id];
  const { data } = await db.from("mcp_users").select("project_ids, groups").eq("is_active", true);
  const ids = new Set<string>();
  for (const u of (data ?? []) as { project_ids: string[]; groups: string[] }[]) if (u.groups.includes("collab")) for (const id of u.project_ids) ids.add(id);
  return [...ids];
}

const projectArg = z.string().min(2).max(200).describe('Project name or "Client — Project" label.');

export function registerCollabAdminTools(server: McpServer): void {
  server.registerTool(
    "collab_inbox",
    {
      title: "Client Collaboration: Inbox",
      description: "What clients did and what waits for Shoaib, for every project with a collab user (or one project): unread client messages, requests they answered in the last 14 days, open tasks for Shoaib, facts they marked wrong or unsure, and docs they changed in the last 7 days. Reading marks the client messages as read.\n\nArgs: project (optional).",
      inputSchema: { project: projectArg.optional() },
      annotations: READ,
    },
    async (a: { project?: string }) => {
      try {
        const ids = await scope(a.project);
        if (!ids.length) return text("No project has a collab user yet.");
        const week = new Date(Date.now() - 7 * 864e5).toISOString();
        const [box, names, facts, docs] = await Promise.all([
          inbox(ids, "shoaib"),
          projectNames(ids),
          listFactChecks(ids, { limit: 30 }),
          db.from("kb_doc_history").select("project_id, doc_type, slug, changed_by, changed_at").in("project_id", ids).gte("changed_at", week).order("changed_at", { ascending: false }).limit(30),
        ]);
        if (box.unreadMessages.length) await db.from("collab_messages").update({ read_at: new Date().toISOString() }).in("id", box.unreadMessages.map((m) => m.id));
        const n = (id: string) => names.get(id) ?? "?";
        const doubtful = facts.filter((f) => f.verdict !== "verified");
        const parts = [
          `## Client messages (${box.unreadMessages.length} new)\n${box.unreadMessages.map((m) => `- [${n(m.project_id)}] ${m.sender_email}, ${m.created_at.slice(0, 16).replace("T", " ")} UTC: ${m.body}`).join("\n") || "- none"}`,
          `## Answered requests, last 14 days (${box.requests.length})\n${box.requests.map((r) => `- [${n(r.project_id)}] ${r.kind}: ${r.title} → ${r.status.toUpperCase()} by ${r.responded_by}${r.response ? `: ${r.response}` : ""}${r.asset_ids.length ? ` (${r.asset_ids.length} file(s))` : ""}`).join("\n") || "- none"}`,
          `## Open tasks for Shoaib (${box.openTasks.length})\n${box.openTasks.map((t) => `- [${n(t.project_id)}] ${t.title} — ${t.status}, owner ${t.owner}${t.due_date ? `, due ${t.due_date}` : ""} (id ${t.id})${t.progress_note ? `\n  Progress: ${t.progress_note}` : ""}`).join("\n") || "- none"}`,
          `## Facts marked wrong / unsure (${doubtful.length})\n${doubtful.map((f) => `- [${n(f.project_id)}] ${f.verdict.toUpperCase()}: ${f.claim}${f.correct_value ? ` → ${f.correct_value}` : ""} (${f.checked_by}, ${f.created_at.slice(0, 10)})`).join("\n") || "- none"}`,
          `## Docs changed by clients, last 7 days\n${((docs.data ?? []) as { project_id: string; doc_type: string; slug: string; changed_by: string; changed_at: string }[]).map((d) => `- [${n(d.project_id)}] ${d.doc_type}/${d.slug} by ${d.changed_by}, ${d.changed_at.slice(0, 16).replace("T", " ")}`).join("\n") || "- none"}`,
        ];
        return text(parts.join("\n\n"));
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "collab_request_create",
    {
      title: "Client Collaboration: Ask For Approval Or A Document",
      description: `Asks the client(s) of a project to approve something or to send a document. They see it in their Claude (collab_inbox) and get an email. Needs confirm=true (it emails the client); without it you get a preview.

Args: project, kind (approval | document), title, details (optional), link (optional: what to approve, e.g. a design link), confirm.`,
      inputSchema: { project: projectArg, kind: z.enum(REQUEST_KINDS), title: z.string().min(3).max(200), details: z.string().max(4000).optional(), link: z.string().url().max(2000).optional(), confirm: z.boolean().optional() },
      annotations: WRITE,
    },
    async (a: { project: string; kind: (typeof REQUEST_KINDS)[number]; title: string; details?: string; link?: string; confirm?: boolean }) => {
      try {
        const p = await findProject(a.project);
        const summary = `${a.kind === "approval" ? "Approval" : "Document"} request to ${labelOf(p)}: "${a.title}"${a.details ? `\n${a.details}` : ""}${a.link ? `\nLink: ${a.link}` : ""}`;
        if (!a.confirm) return text(`PREVIEW (nothing sent): ${summary}\nCall again with confirm=true to send it.`);
        const r = await createRequest({ projectId: p.id, kind: a.kind, title: a.title, details: a.details, link: a.link, by: OWNER_EMAIL });
        await notifyClients(p.id, `${a.kind === "approval" ? "Please approve" : "Please send"}: ${a.title}${a.details ? `\n\n${a.details}` : ""}${a.link ? `\n\n${a.link}` : ""}`);
        return text(`Sent. Request id ${r.id}.`);
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "collab_request_list",
    {
      title: "Client Collaboration: Requests",
      description: "Approval and document requests of a project (or all collab projects): open, or all with all=true.\n\nArgs: project (optional), all (optional).",
      inputSchema: { project: projectArg.optional(), all: z.boolean().optional() },
      annotations: READ,
    },
    async (a: { project?: string; all?: boolean }) => {
      try {
        const ids = await scope(a.project);
        const [rows, names] = await Promise.all([listRequests(ids, { openOnly: !a.all }), projectNames(ids)]);
        return text(rows.map((r) => `- [${names.get(r.project_id) ?? "?"}] ${r.kind}: ${r.title} — ${r.status} (id ${r.id})${r.response ? `\n  Answer: ${r.response}` : ""}${r.asset_ids.length ? `\n  Files: ${r.asset_ids.join(", ")}` : ""}`).join("\n") || "No requests.");
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "collab_request_cancel",
    {
      title: "Client Collaboration: Cancel A Request",
      description: "Cancels an open request (the client no longer sees it).\n\nArgs: requestId.",
      inputSchema: { requestId: z.string().uuid() },
      annotations: WRITE,
    },
    async (a: { requestId: string }) => {
      try {
        const r = await cancelRequest(a.requestId);
        return text(`Cancelled "${r.title}".`);
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "collab_message_send",
    {
      title: "Client Collaboration: Message The Client",
      description: "Sends a message to the client(s) of a project: it shows in their Claude and they get an email. Needs confirm=true; without it you get a preview.\n\nArgs: project, text, confirm.",
      inputSchema: { project: projectArg, text: z.string().min(1).max(4000), confirm: z.boolean().optional() },
      annotations: WRITE,
    },
    async (a: { project: string; text: string; confirm?: boolean }) => {
      try {
        const p = await findProject(a.project);
        if (!a.confirm) return text(`PREVIEW (nothing sent) to ${labelOf(p)}:\n${a.text}\nCall again with confirm=true to send it.`);
        await sendMessage({ projectId: p.id, sender: "shoaib", email: OWNER_EMAIL, body: a.text });
        await notifyClients(p.id, `New message:\n\n${a.text}`);
        return text(`Sent to ${labelOf(p)}.`);
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "collab_messages",
    {
      title: "Client Collaboration: Message Thread",
      description: "The message thread with a project's client, oldest first (last 50). Marks client messages as read.\n\nArgs: project.",
      inputSchema: { project: projectArg },
      annotations: READ,
    },
    async (a: { project: string }) => {
      try {
        const p = await findProject(a.project);
        const msgs = await readMessages([p.id], "shoaib");
        return text(msgs.map((m) => `- ${m.created_at.slice(0, 16).replace("T", " ")} UTC ${m.sender === "shoaib" ? "Shoaib" : m.sender_email}: ${m.body}`).join("\n") || "No messages yet.");
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "collab_task_list",
    {
      title: "Client Collaboration: Tasks",
      description: "The shared task list of a project (or all collab projects): open tasks, or all with includeClosed.\n\nArgs: project (optional), includeClosed (optional).",
      inputSchema: { project: projectArg.optional(), includeClosed: z.boolean().optional() },
      annotations: READ,
    },
    async (a: { project?: string; includeClosed?: boolean }) => {
      try {
        const ids = await scope(a.project);
        const [rows, names] = await Promise.all([listTasks(ids, { includeClosed: a.includeClosed }), projectNames(ids)]);
        return text(rows.map((t) => `- [${names.get(t.project_id) ?? "?"}] ${t.title} — ${t.status}, owner ${t.owner}${t.due_date ? `, due ${t.due_date}` : ""} (id ${t.id})${t.progress_note ? `\n  Progress: ${t.progress_note}` : ""}`).join("\n") || "No tasks.");
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "collab_task_add",
    {
      title: "Client Collaboration: Add A Task",
      description: "Adds a task to a project's shared list (the client sees it in their Claude).\n\nArgs: project, title, details (optional), owner (shoaib | client | both; default shoaib), dueDate (optional YYYY-MM-DD).",
      inputSchema: { project: projectArg, title: z.string().min(2).max(200), details: z.string().max(4000).optional(), owner: z.enum(TASK_OWNERS).optional(), dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() },
      annotations: WRITE,
    },
    async (a: { project: string; title: string; details?: string; owner?: (typeof TASK_OWNERS)[number]; dueDate?: string }) => {
      try {
        const p = await findProject(a.project);
        const t = await addTask({ projectId: p.id, title: a.title, details: a.details, owner: a.owner, dueDate: a.dueDate, by: OWNER_EMAIL });
        return text(`Added to ${labelOf(p)}: ${t.title} (id ${t.id}).`);
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "collab_task_update",
    {
      title: "Client Collaboration: Update A Task",
      description: "Changes a shared task: status (todo | doing | blocked | done | dropped), progress note, title, details, owner, due date.\n\nArgs: taskId and any of those.",
      inputSchema: {
        taskId: z.string().uuid(),
        status: z.enum(TASK_STATUSES).optional(),
        progressNote: z.string().max(4000).optional(),
        title: z.string().min(2).max(200).optional(),
        details: z.string().max(4000).optional(),
        owner: z.enum(TASK_OWNERS).optional(),
        dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      },
      annotations: WRITE,
    },
    async (a: { taskId: string; status?: (typeof TASK_STATUSES)[number]; progressNote?: string; title?: string; details?: string; owner?: (typeof TASK_OWNERS)[number]; dueDate?: string }) => {
      try {
        const { data } = await db.from("collab_tasks").select("project_id").eq("id", a.taskId).maybeSingle();
        if (!data) throw new Error("No such task.");
        const t = await updateTask([data.project_id as string], a.taskId, { status: a.status, progressNote: a.progressNote, title: a.title, details: a.details, owner: a.owner, dueDate: a.dueDate }, OWNER_EMAIL);
        return text(`Updated: ${t.title} — ${t.status}.`);
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "collab_fact_checks",
    {
      title: "Client Collaboration: Fact Checks",
      description: "Facts the client checked for a project (or all collab projects), newest first.\n\nArgs: project (optional), verdict (optional: verified | wrong | unsure).",
      inputSchema: { project: projectArg.optional(), verdict: z.enum(VERDICTS).optional() },
      annotations: READ,
    },
    async (a: { project?: string; verdict?: (typeof VERDICTS)[number] }) => {
      try {
        const ids = await scope(a.project);
        const [rows, names] = await Promise.all([listFactChecks(ids, { verdict: a.verdict }), projectNames(ids)]);
        return text(rows.map((f) => `- [${names.get(f.project_id) ?? "?"}] ${f.verdict.toUpperCase()}: ${f.claim}${f.correct_value ? ` → ${f.correct_value}` : ""}${f.evidence ? ` (evidence: ${f.evidence})` : ""}${f.source_url ? ` ${f.source_url}` : ""} — ${f.checked_by}, ${f.created_at.slice(0, 10)}`).join("\n") || "No fact checks yet.");
      } catch (e) {
        return fail(e);
      }
    }
  );
}
