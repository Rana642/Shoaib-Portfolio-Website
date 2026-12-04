"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getAdminUser } from "../auth";
import { addTask, cancelRequest, createRequest, notifyClients, sendMessage, updateTask, REQUEST_KINDS, TASK_OWNERS, TASK_STATUSES } from "../../collab";
import { db } from "../db";

/** Dashboard side of client collaboration (/dashboard/collab). */

const OWNER_EMAIL = "shoaib.nabi.noor@gmail.com";
const PATH = "/dashboard/collab";

async function assertAuthed() {
  const user = await getAdminUser();
  if (!user) redirect("/dashboard/login");
}

const str = (f: FormData, k: string, max: number) => String(f.get(k) ?? "").trim().slice(0, max);

export async function collabSendMessage(projectId: string, formData: FormData) {
  await assertAuthed();
  const body = str(formData, "body", 4000);
  if (!body) return;
  await sendMessage({ projectId, sender: "shoaib", email: OWNER_EMAIL, body });
  await notifyClients(projectId, `New message:\n\n${body}`);
  revalidatePath(PATH);
}

export async function collabCreateRequest(projectId: string, formData: FormData) {
  await assertAuthed();
  const kind = str(formData, "kind", 20) as (typeof REQUEST_KINDS)[number];
  const title = str(formData, "title", 200);
  if (!REQUEST_KINDS.includes(kind) || title.length < 3) return;
  const details = str(formData, "details", 4000) || undefined;
  const link = str(formData, "link", 2000) || undefined;
  if (link && !/^https:\/\//.test(link)) return;
  await createRequest({ projectId, kind, title, details, link, by: OWNER_EMAIL });
  await notifyClients(projectId, `${kind === "approval" ? "Please approve" : "Please send"}: ${title}${details ? `\n\n${details}` : ""}${link ? `\n\n${link}` : ""}`);
  revalidatePath(PATH);
}

export async function collabCancelRequest(id: string) {
  await assertAuthed();
  await cancelRequest(id);
  revalidatePath(PATH);
}

export async function collabAddTask(projectId: string, formData: FormData) {
  await assertAuthed();
  const title = str(formData, "title", 200);
  if (title.length < 2) return;
  const owner = str(formData, "owner", 10) as (typeof TASK_OWNERS)[number];
  const due = str(formData, "due", 10);
  await addTask({ projectId, title, owner: TASK_OWNERS.includes(owner) ? owner : "shoaib", dueDate: /^\d{4}-\d{2}-\d{2}$/.test(due) ? due : undefined, by: OWNER_EMAIL });
  revalidatePath(PATH);
}

export async function collabSetTaskStatus(id: string, status: string) {
  await assertAuthed();
  if (!TASK_STATUSES.includes(status as (typeof TASK_STATUSES)[number])) return;
  const { data } = await db.from("collab_tasks").select("project_id").eq("id", id).maybeSingle();
  if (!data) return;
  await updateTask([data.project_id as string], id, { status: status as (typeof TASK_STATUSES)[number] }, OWNER_EMAIL);
  revalidatePath(PATH);
}
