import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { db } from "./dashboard/db";
import { uploadObject } from "./storage";
import { kbUploadUrl, registerAsset, signUploadToken, sniff } from "./kb-files";
import {
  ANSWERS,
  TASK_OWNERS,
  TASK_STATUSES,
  VERDICTS,
  addFactCheck,
  addTask,
  answerRequest,
  inbox,
  listFactChecks,
  listRequests,
  listTasks,
  notifyShoaib,
  projectNames,
  readMessages,
  sendMessage,
  updateTask,
} from "./collab";

/**
 * Groups "kb_write" and "collab" of the restricted user MCP (Shoaib,
 * 2026-12-03; first user Ahmed Jahanzaib Shah — Tad Pharma, Meezab Z).
 * - kb_write: create / update knowledge docs of HIS projects (never delete;
 *   the old version is kept in kb_doc_history and Shoaib gets an email),
 *   and save documents (PDF, Word, Excel, PowerPoint, images) to his KB.
 * - collab: a shared task list, fact checks (the project's source of facts),
 *   Shoaib's approval / document requests, and a message thread with Shoaib.
 * Every tool resolves the project from the user's own project_ids only.
 */

export const COLLAB_INSTRUCTIONS =
  "Working with Shoaib (Ads by Shoaib): at the start of a session call collab_inbox and tell the user what is waiting (messages, approvals, document requests, tasks). Keep the shared task list current with task_add / task_update when work moves. When the user confirms or corrects a fact, record it with fact_check (with the evidence), and update the doc with kb_write_doc when the user wants the knowledge base changed. Answer Shoaib's requests only with the user's explicit decision (request_answer); never approve on your own. Use message_send to pass a note to Shoaib.";
export const KB_WRITE_INSTRUCTIONS =
  "You may also write to the knowledge base of your own projects with kb_write_doc (create or update a doc; nothing is ever deleted, the previous version is kept) and save documents with kb_save_file or kb_upload_link. Write only what the user gave or confirmed; never invent facts.";

const ok = (text: string, structured?: Record<string, unknown>) => ({ content: [{ type: "text" as const, text }], ...(structured ? { structuredContent: structured } : {}) });
const fail = (error: unknown) => ({ content: [{ type: "text" as const, text: `Error: ${error instanceof Error ? error.message : String(error)}` }], isError: true });
const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

const projectArg = z.string().min(2).max(200).optional().describe("Project name. Leave it out when you have only one project.");
const docTypeArg = z.string().regex(/^[a-z0-9_]{2,40}$/, "lowercase letters, digits, underscore").describe("e.g. memory, marketing_doc, company_brain, source_of_facts, progress_log, brand_position, nap");
const slugArg = z.string().regex(/^[a-z0-9][a-z0-9-]{0,60}$/, "lowercase letters/digits/hyphen").optional();
const MAX_FILE = 25 * 1024 * 1024;

type Project = { id: string; name: string };
type User = { id: string; email: string; name: string | null; project_ids: string[] };

/** One of the user's granted projects: by name, or the only one when no name is given. */
async function myProject(allowed: string[], name?: string): Promise<Project> {
  if (!allowed.length) throw new Error("No project has been granted to you yet.");
  const { data } = await db.from("client_projects").select("id, name").in("id", allowed);
  const rows = (data ?? []) as Project[];
  if (!name) {
    if (rows.length === 1) return rows[0];
    throw new Error(`Say which project: ${rows.map((r) => r.name).join(", ")}.`);
  }
  const needle = name.toLowerCase().trim();
  const hits = rows.filter((r) => r.name.toLowerCase().includes(needle) || needle.includes(r.name.toLowerCase()));
  if (hits.length !== 1) throw new Error(hits.length ? `"${name}" matches more than one project: ${hits.map((r) => r.name).join(", ")}.` : `No project of yours matches "${name}". Yours: ${rows.map((r) => r.name).join(", ")}.`);
  return hits[0];
}

/** Project ids to act on: one named project, or all of the user's. */
async function scope(allowed: string[], name?: string): Promise<string[]> {
  return name ? [(await myProject(allowed, name)).id] : allowed;
}

const who = (u: User) => (u.name ? `${u.name} (${u.email})` : u.email);

async function fetchFile(url: string): Promise<{ buffer: Buffer; name: string }> {
  const u = new URL(url);
  if (u.protocol !== "https:") throw new Error("Only https links.");
  const res = await fetch(u, { redirect: "follow" });
  if (!res.ok) throw new Error(`Couldn't download the file (HTTP ${res.status}).`);
  const len = Number(res.headers.get("content-length") ?? 0);
  if (len > MAX_FILE) throw new Error("The file is over 25 MB.");
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length > MAX_FILE) throw new Error("The file is over 25 MB.");
  const cd = res.headers.get("content-disposition") ?? "";
  const name = /filename\*?=(?:UTF-8'')?"?([^";]+)/i.exec(cd)?.[1] ?? decodeURIComponent(u.pathname.split("/").pop() || "file");
  return { buffer, name };
}

export function registerUserCollabTools(server: McpServer, user: User & { groups: string[] }): void {
  const allowed = user.project_ids;

  // ── kb_write ────────────────────────────────────────────────────
  if (user.groups.includes("kb_write")) {
    server.registerTool(
      "kb_write_doc",
      {
        title: "Write A Knowledge Doc",
        description: `Creates or updates one knowledge doc of your project (markdown). Same docType + slug = update. Nothing is ever deleted: the previous version is kept, and Shoaib is told what changed.

Use it for the company brain (docType company_brain), the source of facts (source_of_facts), progress notes (progress_log, mode append), or any brand doc the user wants changed. Write only what the user gave or confirmed.

Args: project (optional), docType, slug (default "main"), title (needed when creating), content, mode ("replace" default | "append" adds to the end).`,
        inputSchema: {
          project: projectArg,
          docType: docTypeArg,
          slug: slugArg,
          title: z.string().min(1).max(200).optional(),
          content: z.string().min(1).max(100_000),
          mode: z.enum(["replace", "append"]).optional(),
        },
        annotations: WRITE,
      },
      async (a: { project?: string; docType: string; slug?: string; title?: string; content: string; mode?: "replace" | "append" }) => {
        try {
          const project = await myProject(allowed, a.project);
          const slug = a.slug ?? "main";
          const { data: existing } = await db.from("project_knowledge_docs").select("title, content").eq("project_id", project.id).eq("doc_type", a.docType).eq("slug", slug).maybeSingle();
          const title = a.title ?? (existing?.title as string | undefined);
          if (!title) throw new Error("title is needed when creating a new doc.");
          const content = a.mode === "append" && existing?.content ? `${existing.content}\n\n${a.content}` : a.content;
          const { error: hErr } = await db.from("kb_doc_history").insert({ project_id: project.id, doc_type: a.docType, slug, title: existing?.title ?? null, content: existing?.content ?? null, changed_by: user.email });
          if (hErr) throw new Error(hErr.message);
          const { error } = await db.from("project_knowledge_docs").upsert({ project_id: project.id, doc_type: a.docType, slug, title, content, updated_at: new Date().toISOString() }, { onConflict: "project_id,doc_type,slug" });
          if (error) throw new Error(error.message);
          await notifyShoaib(project.id, who(user), `${existing ? "Updated" : "Created"} the doc ${a.docType}/${slug} "${title}" (${a.mode ?? "replace"}, ${content.length} characters).`);
          return ok(`${existing ? "Updated" : "Created"} ${a.docType}/${slug} in ${project.name} (${content.length} characters). The previous version is kept.`);
        } catch (e) {
          return fail(e);
        }
      }
    );

    server.registerTool(
      "kb_doc_history",
      {
        title: "Earlier Versions Of A Doc",
        description: "Lists the earlier versions of one doc of your project (who changed it and when), newest first. Set full=true to see the old text.\n\nArgs: project (optional), docType, slug (default \"main\"), full (optional).",
        inputSchema: { project: projectArg, docType: docTypeArg, slug: slugArg, full: z.boolean().optional() },
        annotations: READ,
      },
      async (a: { project?: string; docType: string; slug?: string; full?: boolean }) => {
        try {
          const project = await myProject(allowed, a.project);
          const { data } = await db.from("kb_doc_history").select("title, content, changed_by, changed_at").eq("project_id", project.id).eq("doc_type", a.docType).eq("slug", a.slug ?? "main").order("changed_at", { ascending: false }).limit(20);
          const rows = (data ?? []) as { title: string | null; content: string | null; changed_by: string; changed_at: string }[];
          if (!rows.length) return ok("No earlier versions.");
          return ok(rows.map((r, i) => `${i + 1}. before ${r.changed_by}'s change on ${r.changed_at.slice(0, 16).replace("T", " ")} UTC: ${r.content === null ? "(the doc did not exist)" : a.full ? `\n${r.content}` : `${r.content.length} characters`}`).join("\n"));
        } catch (e) {
          return fail(e);
        }
      }
    );

    server.registerTool(
      "kb_save_file",
      {
        title: "Save A Document To My Knowledge Base",
        description: `Saves one file into your project's knowledge base: PDF, Word (.docx), Excel (.xlsx), PowerPoint (.pptx) or an image, up to 25 MB. Give \`url\` = a public https link to it (a Google Drive share link works only if it downloads directly). If the file is in the chat or on the user's computer, use kb_upload_link instead.

Args: project (optional), url, title, notes (optional), requestId (optional: the document request this answers; then the request is marked sent).`,
        inputSchema: {
          project: projectArg,
          url: z.string().url().max(2000),
          title: z.string().min(1).max(150),
          notes: z.string().max(1500).optional(),
          requestId: z.string().uuid().optional(),
        },
        annotations: { ...WRITE, openWorldHint: true },
      },
      async (a: { project?: string; url: string; title: string; notes?: string; requestId?: string }) => {
        try {
          const project = await myProject(allowed, a.project);
          const { buffer, name } = await fetchFile(a.url);
          const type = sniff(buffer, name);
          if (!type) throw new Error("Not a supported file: PDF, Word, Excel, PowerPoint or an image.");
          const key = `knowledge/${project.id}/uploads/${randomUUID()}.${type.ext}`;
          await uploadObject(key, buffer, type.mime);
          const kind = type.mime.startsWith("image/") ? "reference_image" : "document";
          const asset = await registerAsset({ projectId: project.id, kind, title: a.title, key, contentType: type.mime, notes: [a.notes?.trim(), `Saved by ${user.email}, ${new Date().toISOString().slice(0, 10)}.`].filter(Boolean).join("\n") });
          let answered = "";
          if (a.requestId) {
            await answerRequest([project.id], a.requestId, { answer: "sent", assetIds: [asset.id], by: user.email });
            answered = " The document request is marked sent.";
          }
          await notifyShoaib(project.id, who(user), `Saved a file: "${a.title}" (${type.ext}, ${Math.round(buffer.length / 1024)} KB).${answered}\n${asset.url}`);
          return ok(`Saved to ${project.name}: "${a.title}" (${type.ext}, ${Math.round(buffer.length / 1024)} KB).${answered}\nLink: ${asset.url}`, { asset_id: asset.id, url: asset.url });
        } catch (e) {
          return fail(e);
        }
      }
    );

    server.registerTool(
      "kb_upload_link",
      {
        title: "Get A Link To Upload Documents",
        description: `Gives a link (valid 1 hour) where the user picks files from their computer or phone: PDF, Word, Excel, PowerPoint or images, up to 10 files of 25 MB. They are saved to the project's knowledge base. Afterwards, if this answered a document request, call request_answer with answer "sent".

Args: project (optional), title, notes (optional).`,
        inputSchema: { project: projectArg, title: z.string().min(1).max(150), notes: z.string().max(1500).optional() },
        annotations: WRITE,
      },
      async (a: { project?: string; title: string; notes?: string }) => {
        try {
          const project = await myProject(allowed, a.project);
          const notes = [a.notes?.trim(), `Uploaded by ${user.email} through a link.`].filter(Boolean).join("\n");
          const url = kbUploadUrl(signUploadToken({ p: project.id, k: "document", pr: null, t: a.title.slice(0, 200), n: notes, m: false }));
          return ok(`Upload link for ${project.name}, valid for 1 hour:\n${url}`, { url });
        } catch (e) {
          return fail(e);
        }
      }
    );
  }

  if (!user.groups.includes("collab")) return;

  // ── inbox ───────────────────────────────────────────────────────
  server.registerTool(
    "collab_inbox",
    {
      title: "My Inbox From Ads By Shoaib",
      description: "What is waiting for you from Shoaib across your projects: unread messages, open approval and document requests, and open tasks that are yours. Call it at the start of a session. Reading it marks Shoaib's messages as read.",
      inputSchema: { project: projectArg },
      annotations: READ,
    },
    async (a: { project?: string }) => {
      try {
        const ids = await scope(allowed, a.project);
        const [box, names] = await Promise.all([inbox(ids, "client"), projectNames(ids)]);
        if (box.unreadMessages.length) await db.from("collab_messages").update({ read_at: new Date().toISOString() }).in("id", box.unreadMessages.map((m) => m.id));
        const n = (id: string) => names.get(id) ?? "?";
        const parts: string[] = [];
        parts.push(`## Messages from Shoaib (${box.unreadMessages.length} new)\n${box.unreadMessages.map((m) => `- [${n(m.project_id)}] ${m.created_at.slice(0, 16).replace("T", " ")} UTC: ${m.body}`).join("\n") || "- none"}`);
        parts.push(`## Requests waiting for your answer (${box.requests.length})\n${box.requests.map((r) => `- [${n(r.project_id)}] ${r.kind.toUpperCase()}: ${r.title} (id ${r.id})${r.details ? `\n  ${r.details}` : ""}${r.link ? `\n  Link: ${r.link}` : ""}`).join("\n") || "- none"}`);
        parts.push(`## Open tasks for you (${box.openTasks.length})\n${box.openTasks.map((t) => `- [${n(t.project_id)}] ${t.title} — ${t.status}${t.due_date ? `, due ${t.due_date}` : ""} (id ${t.id})`).join("\n") || "- none"}`);
        return ok(parts.join("\n\n"));
      } catch (e) {
        return fail(e);
      }
    }
  );

  // ── tasks ───────────────────────────────────────────────────────
  const fmtTask = (t: { id: string; title: string; status: string; owner: string; due_date: string | null; progress_note: string | null; details: string | null; updated_at: string }, name: string) =>
    `- [${name}] ${t.title} — ${t.status}, owner ${t.owner}${t.due_date ? `, due ${t.due_date}` : ""}, updated ${t.updated_at.slice(0, 10)} (id ${t.id})${t.details ? `\n  ${t.details}` : ""}${t.progress_note ? `\n  Progress: ${t.progress_note}` : ""}`;

  server.registerTool(
    "task_list",
    {
      title: "Shared Task List",
      description: "The task list you share with Shoaib for your project(s): open tasks, or all with includeClosed.\n\nArgs: project (optional; all your projects when left out), includeClosed (optional).",
      inputSchema: { project: projectArg, includeClosed: z.boolean().optional() },
      annotations: READ,
    },
    async (a: { project?: string; includeClosed?: boolean }) => {
      try {
        const ids = await scope(allowed, a.project);
        const [tasks, names] = await Promise.all([listTasks(ids, { includeClosed: a.includeClosed }), projectNames(ids)]);
        return ok(tasks.length ? tasks.map((t) => fmtTask(t, names.get(t.project_id) ?? "?")).join("\n") : "No tasks.");
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "task_add",
    {
      title: "Add A Task",
      description: "Adds a task to the shared list (Shoaib sees it and gets an email).\n\nArgs: project (optional), title, details (optional), owner (shoaib | client | both; default shoaib), dueDate (optional, YYYY-MM-DD).",
      inputSchema: {
        project: projectArg,
        title: z.string().min(2).max(200),
        details: z.string().max(4000).optional(),
        owner: z.enum(TASK_OWNERS).optional(),
        dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      },
      annotations: WRITE,
    },
    async (a: { project?: string; title: string; details?: string; owner?: (typeof TASK_OWNERS)[number]; dueDate?: string }) => {
      try {
        const project = await myProject(allowed, a.project);
        const t = await addTask({ projectId: project.id, title: a.title, details: a.details, owner: a.owner, dueDate: a.dueDate, by: user.email });
        await notifyShoaib(project.id, who(user), `New task: ${t.title} (owner ${t.owner}${t.due_date ? `, due ${t.due_date}` : ""})${t.details ? `\n${t.details}` : ""}`);
        return ok(`Added to ${project.name}: ${t.title} (id ${t.id}).`);
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "task_update",
    {
      title: "Update A Task",
      description: "Changes a task: its status (todo | doing | blocked | done | dropped), a progress note, title, details, owner or due date.\n\nArgs: taskId, and any of status, progressNote, title, details, owner, dueDate.",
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
        const t = await updateTask(allowed, a.taskId, { status: a.status, progressNote: a.progressNote, title: a.title, details: a.details, owner: a.owner, dueDate: a.dueDate }, user.email);
        await notifyShoaib(t.project_id, who(user), `Task "${t.title}" is now ${t.status}.${a.progressNote ? `\nProgress: ${a.progressNote}` : ""}`);
        return ok(`Updated: ${t.title} — ${t.status}.`);
      } catch (e) {
        return fail(e);
      }
    }
  );

  // ── fact checks ─────────────────────────────────────────────────
  server.registerTool(
    "fact_check",
    {
      title: "Record A Fact Check",
      description: `Records that a fact in the knowledge base was checked: verified (correct), wrong (give the correct value), or unsure. Add the evidence (where it was checked) and a source link when there is one. This builds the project's source of facts. When a fact is wrong and the user wants the doc fixed, also update it with kb_write_doc.

Args: project (optional), claim (the fact, word for word), verdict, correctValue (when wrong), evidence, sourceUrl, docType + slug (the doc it is in, optional).`,
      inputSchema: {
        project: projectArg,
        claim: z.string().min(3).max(2000),
        verdict: z.enum(VERDICTS),
        correctValue: z.string().max(2000).optional(),
        evidence: z.string().max(4000).optional(),
        sourceUrl: z.string().url().max(2000).optional(),
        docType: docTypeArg.optional(),
        slug: slugArg,
      },
      annotations: WRITE,
    },
    async (a: { project?: string; claim: string; verdict: (typeof VERDICTS)[number]; correctValue?: string; evidence?: string; sourceUrl?: string; docType?: string; slug?: string }) => {
      try {
        const project = await myProject(allowed, a.project);
        if (a.verdict === "wrong" && !a.correctValue) throw new Error("For a wrong fact, give correctValue.");
        const f = await addFactCheck({ projectId: project.id, ...a, by: user.email });
        if (a.verdict !== "verified") await notifyShoaib(project.id, who(user), `Fact marked ${a.verdict}: "${a.claim}"${a.correctValue ? `\nCorrect: ${a.correctValue}` : ""}${a.evidence ? `\nEvidence: ${a.evidence}` : ""}`);
        return ok(`Recorded (${f.verdict}) for ${project.name}.`);
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "fact_check_list",
    {
      title: "Fact Checks",
      description: "The facts checked so far for your project(s), newest first: verdict, correct value, evidence, who checked and when.\n\nArgs: project (optional), verdict (optional filter).",
      inputSchema: { project: projectArg, verdict: z.enum(VERDICTS).optional() },
      annotations: READ,
    },
    async (a: { project?: string; verdict?: (typeof VERDICTS)[number] }) => {
      try {
        const ids = await scope(allowed, a.project);
        const [rows, names] = await Promise.all([listFactChecks(ids, { verdict: a.verdict }), projectNames(ids)]);
        if (!rows.length) return ok("No fact checks yet.");
        return ok(rows.map((f) => `- [${names.get(f.project_id) ?? "?"}] ${f.verdict.toUpperCase()}: ${f.claim}${f.correct_value ? ` → ${f.correct_value}` : ""}${f.evidence ? ` (evidence: ${f.evidence})` : ""}${f.source_url ? ` ${f.source_url}` : ""} — ${f.checked_by}, ${f.created_at.slice(0, 10)}`).join("\n"));
      } catch (e) {
        return fail(e);
      }
    }
  );

  // ── requests ────────────────────────────────────────────────────
  server.registerTool(
    "request_list",
    {
      title: "Shoaib's Requests",
      description: "Approval and document requests from Shoaib for your project(s). Open ones by default; set all=true for answered ones too.\n\nArgs: project (optional), all (optional).",
      inputSchema: { project: projectArg, all: z.boolean().optional() },
      annotations: READ,
    },
    async (a: { project?: string; all?: boolean }) => {
      try {
        const ids = await scope(allowed, a.project);
        const [rows, names] = await Promise.all([listRequests(ids, { openOnly: !a.all }), projectNames(ids)]);
        if (!rows.length) return ok(a.all ? "No requests." : "No open requests.");
        return ok(rows.map((r) => `- [${names.get(r.project_id) ?? "?"}] ${r.kind.toUpperCase()}: ${r.title} — ${r.status} (id ${r.id})${r.details ? `\n  ${r.details}` : ""}${r.link ? `\n  Link: ${r.link}` : ""}${r.response ? `\n  Answer: ${r.response}` : ""}`).join("\n"));
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "request_answer",
    {
      title: "Answer A Request",
      description: `Answers one of Shoaib's requests, only with the user's own decision (never decide for them).
- approval → answer "approved", "changes" (say what to change in response) or "rejected".
- document → upload first (kb_save_file or kb_upload_link), then answer "sent" with the file ids in assetIds; or "rejected" with the reason.

Args: requestId, answer (approved | changes | rejected | sent), response (the user's words), assetIds (optional).`,
      inputSchema: { requestId: z.string().uuid(), answer: z.enum(ANSWERS), response: z.string().max(4000).optional(), assetIds: z.array(z.string().uuid()).max(20).optional() },
      annotations: WRITE,
    },
    async (a: { requestId: string; answer: (typeof ANSWERS)[number]; response?: string; assetIds?: string[] }) => {
      try {
        if (a.answer === "changes" && !a.response) throw new Error("Say what should change in response.");
        const r = await answerRequest(allowed, a.requestId, { answer: a.answer, response: a.response, assetIds: a.assetIds, by: user.email });
        await notifyShoaib(r.project_id, who(user), `${r.kind === "approval" ? "Approval" : "Document request"} "${r.title}": ${r.status.toUpperCase()}${r.response ? `\n${r.response}` : ""}${r.asset_ids.length ? `\n${r.asset_ids.length} file(s) attached.` : ""}`);
        return ok(`Answered "${r.title}": ${r.status}. Shoaib has been told.`);
      } catch (e) {
        return fail(e);
      }
    }
  );

  // ── messages ────────────────────────────────────────────────────
  server.registerTool(
    "message_send",
    {
      title: "Message Shoaib",
      description: "Sends a short note to Shoaib about a project (he gets an email and sees it in his dashboard). Write what the user wants to say, in their words.\n\nArgs: project (optional), text.",
      inputSchema: { project: projectArg, text: z.string().min(1).max(4000) },
      annotations: WRITE,
    },
    async (a: { project?: string; text: string }) => {
      try {
        const project = await myProject(allowed, a.project);
        await sendMessage({ projectId: project.id, sender: "client", email: user.email, body: a.text });
        await notifyShoaib(project.id, who(user), `Message:\n${a.text}`);
        return ok(`Sent to Shoaib (${project.name}).`);
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "message_list",
    {
      title: "Messages With Shoaib",
      description: "The message thread with Shoaib for your project(s), oldest first (last 50). Marks his messages as read.\n\nArgs: project (optional).",
      inputSchema: { project: projectArg },
      annotations: READ,
    },
    async (a: { project?: string }) => {
      try {
        const ids = await scope(allowed, a.project);
        const [msgs, names] = await Promise.all([readMessages(ids, "client"), projectNames(ids)]);
        if (!msgs.length) return ok("No messages yet.");
        return ok(msgs.map((m) => `- [${names.get(m.project_id) ?? "?"}] ${m.created_at.slice(0, 16).replace("T", " ")} UTC ${m.sender === "shoaib" ? "Shoaib" : "You"}: ${m.body}`).join("\n"));
      } catch (e) {
        return fail(e);
      }
    }
  );
}
