import { Card, PageHeader, buttonStyles, inputClasses } from "@/components/dashboard/ui";
import { db } from "@/lib/dashboard/db";
import { listFactChecks, listRequests, listTasks, readMessages } from "@/lib/collab";
import { collabAddTask, collabCancelRequest, collabCreateRequest, collabSendMessage, collabSetTaskStatus } from "@/lib/dashboard/actions/collab";

export const dynamic = "force-dynamic";
export const metadata = { title: "Client inbox" };

/**
 * Client collaboration (2026-12-03): what clients did from their own Claude
 * through the user MCP (groups kb_write / collab), and Shoaib's side of it:
 * messages, approval / document requests, shared tasks, fact checks and doc
 * changes. The same data is on the admin MCP (collab_* tools).
 */

type Project = { id: string; name: string; clients: { name: string } | { name: string }[] | null };
const weekAgo = () => new Date(Date.now() - 7 * 864e5).toISOString();
const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { timeZone: "Asia/Karachi", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export default async function CollabPage() {
  const { data: users } = await db.from("mcp_users").select("email, name, project_ids, groups, is_active, last_seen_at").eq("is_active", true);
  const collabUsers = ((users ?? []) as { email: string; name: string | null; project_ids: string[]; groups: string[]; last_seen_at: string | null }[]).filter((u) => u.groups.includes("collab"));
  const ids = [...new Set(collabUsers.flatMap((u) => u.project_ids))];

  if (!ids.length) {
    return (
      <>
        <PageHeader title="Client inbox" description="Messages, approvals, documents and tasks shared with clients who use their own Claude." />
        <Card className="p-6">
          <p className="text-small text-ink-muted">No client has the collab access yet. Give it with mcp_user_upsert (groups kb_read, kb_write, collab).</p>
        </Card>
      </>
    );
  }

  const week = weekAgo();
  const [{ data: projects }, tasks, requests, facts, { data: docs }] = await Promise.all([
    db.from("client_projects").select("id, name, clients(name)").in("id", ids),
    listTasks(ids, { includeClosed: true }),
    listRequests(ids),
    listFactChecks(ids, { limit: 60 }),
    db.from("kb_doc_history").select("project_id, doc_type, slug, changed_by, changed_at").in("project_id", ids).gte("changed_at", week).order("changed_at", { ascending: false }).limit(60),
  ]);
  const messages = await readMessages(ids, "shoaib", 200);
  const rows = (projects ?? []) as unknown as Project[];

  return (
    <>
      <PageHeader title="Client inbox" description="Messages, approvals, documents and tasks shared with clients who use their own Claude. A message or a request emails the client." />
      <div className="space-y-8">
        {rows.map((p) => {
          const client = Array.isArray(p.clients) ? p.clients[0]?.name : p.clients?.name;
          const people = collabUsers.filter((u) => u.project_ids.includes(p.id));
          const pm = messages.filter((m) => m.project_id === p.id).slice(-12);
          const pr = requests.filter((r) => r.project_id === p.id).slice(0, 12);
          const pt = tasks.filter((t) => t.project_id === p.id);
          const openTasks = pt.filter((t) => ["todo", "doing", "blocked"].includes(t.status));
          const doneTasks = pt.filter((t) => !["todo", "doing", "blocked"].includes(t.status)).slice(0, 5);
          const pf = facts.filter((f) => f.project_id === p.id).slice(0, 10);
          const pd = ((docs ?? []) as { project_id: string; doc_type: string; slug: string; changed_by: string; changed_at: string }[]).filter((d) => d.project_id === p.id).slice(0, 10);
          return (
            <section key={p.id} className="space-y-4">
              <div>
                <h2 className="text-h3 font-semibold">{p.name}</h2>
                <p className="text-small text-ink-muted">
                  {client} · {people.map((u) => `${u.name ?? u.email} (last seen ${u.last_seen_at ? when(u.last_seen_at) : "never"})`).join(", ")}
                </p>
              </div>
              <div className="grid gap-4 lg:grid-cols-2 items-start">
                <Card className="p-5 space-y-3">
                  <h3 className="font-semibold">Messages</h3>
                  <ul className="space-y-2 text-small max-h-80 overflow-y-auto">
                    {pm.length ? (
                      pm.map((m) => (
                        <li key={m.id} className={m.sender === "shoaib" ? "text-right" : ""}>
                          <span className={`inline-block rounded-lg px-3 py-2 ${m.sender === "shoaib" ? "bg-ink/5" : "bg-citrus/15"}`}>{m.body}</span>
                          <span className="block text-tag text-ink-subtle mt-0.5">
                            {m.sender === "shoaib" ? "You" : m.sender_email} · {when(m.created_at)}
                          </span>
                        </li>
                      ))
                    ) : (
                      <li className="text-ink-muted">No messages yet.</li>
                    )}
                  </ul>
                  <form action={collabSendMessage.bind(null, p.id)} className="flex gap-2">
                    <input name="body" required maxLength={4000} placeholder="Message the client (emails them)" className={inputClasses} />
                    <button className={buttonStyles.primary}>Send</button>
                  </form>
                </Card>

                <Card className="p-5 space-y-3">
                  <h3 className="font-semibold">Approvals and documents</h3>
                  <ul className="space-y-2 text-small">
                    {pr.length ? (
                      pr.map((r) => (
                        <li key={r.id} className="border-b border-ink/10 pb-2">
                          <span className="font-medium">{r.kind === "approval" ? "Approve" : "Send"}: {r.title}</span>{" "}
                          <span className={`text-tag rounded-full px-2 py-0.5 ${r.status === "open" ? "bg-citrus/20" : r.status === "approved" || r.status === "sent" ? "bg-forest/15" : "bg-ink/5"}`}>{r.status}</span>
                          {r.response && <span className="block text-ink-muted">“{r.response}” — {r.responded_by}</span>}
                          {r.asset_ids.length > 0 && <span className="block text-ink-muted">{r.asset_ids.length} file(s) in the knowledge base</span>}
                          {r.status === "open" && (
                            <form action={collabCancelRequest.bind(null, r.id)} className="inline">
                              <button className="text-tag text-ink-subtle underline">Cancel</button>
                            </form>
                          )}
                        </li>
                      ))
                    ) : (
                      <li className="text-ink-muted">No requests yet.</li>
                    )}
                  </ul>
                  <form action={collabCreateRequest.bind(null, p.id)} className="space-y-2">
                    <div className="flex gap-2">
                      <select name="kind" className={inputClasses} defaultValue="approval">
                        <option value="approval">Ask to approve</option>
                        <option value="document">Ask for a document</option>
                      </select>
                      <input name="title" required minLength={3} maxLength={200} placeholder="What" className={inputClasses} />
                    </div>
                    <input name="details" maxLength={4000} placeholder="Details (optional)" className={inputClasses} />
                    <input name="link" type="url" maxLength={2000} placeholder="https:// link (optional)" className={inputClasses} />
                    <button className={buttonStyles.secondary}>Send request</button>
                  </form>
                </Card>

                <Card className="p-5 space-y-3">
                  <h3 className="font-semibold">Tasks</h3>
                  <ul className="space-y-2 text-small">
                    {openTasks.length ? (
                      openTasks.map((t) => (
                        <li key={t.id} className="border-b border-ink/10 pb-2">
                          <span className="font-medium">{t.title}</span> <span className="text-tag text-ink-subtle">{t.status} · {t.owner}{t.due_date ? ` · due ${t.due_date}` : ""}</span>
                          {t.progress_note && <span className="block text-ink-muted">{t.progress_note}</span>}
                          <span className="flex gap-3 mt-1">
                            {(["doing", "done", "blocked"] as const)
                              .filter((s) => s !== t.status)
                              .map((s) => (
                                <form key={s} action={collabSetTaskStatus.bind(null, t.id, s)}>
                                  <button className="text-tag underline text-ink-subtle">Mark {s}</button>
                                </form>
                              ))}
                          </span>
                        </li>
                      ))
                    ) : (
                      <li className="text-ink-muted">No open tasks.</li>
                    )}
                    {doneTasks.map((t) => (
                      <li key={t.id} className="text-ink-subtle line-through">{t.title}</li>
                    ))}
                  </ul>
                  <form action={collabAddTask.bind(null, p.id)} className="flex flex-wrap gap-2">
                    <input name="title" required minLength={2} maxLength={200} placeholder="New task" className={`${inputClasses} flex-1 min-w-40`} />
                    <select name="owner" className={inputClasses} defaultValue="shoaib">
                      <option value="shoaib">Me</option>
                      <option value="client">Client</option>
                      <option value="both">Both</option>
                    </select>
                    <input name="due" type="date" className={inputClasses} />
                    <button className={buttonStyles.secondary}>Add</button>
                  </form>
                </Card>

                <Card className="p-5 space-y-3">
                  <h3 className="font-semibold">Fact checks and doc changes</h3>
                  <ul className="space-y-1 text-small">
                    {pf.length ? (
                      pf.map((f) => (
                        <li key={f.id}>
                          <span className={`text-tag rounded-full px-2 py-0.5 mr-1 ${f.verdict === "verified" ? "bg-forest/15" : f.verdict === "wrong" ? "bg-red-100" : "bg-ink/5"}`}>{f.verdict}</span>
                          {f.claim}
                          {f.correct_value ? ` → ${f.correct_value}` : ""}
                        </li>
                      ))
                    ) : (
                      <li className="text-ink-muted">No fact checks yet.</li>
                    )}
                  </ul>
                  <p className="text-tag text-ink-subtle pt-2">Docs changed by the client in the last 7 days</p>
                  <ul className="space-y-1 text-small">
                    {pd.length ? pd.map((d, i) => <li key={i}>{d.doc_type}/{d.slug} · {d.changed_by} · {when(d.changed_at)}</li>) : <li className="text-ink-muted">None.</li>}
                  </ul>
                </Card>
              </div>
            </section>
          );
        })}
      </div>
    </>
  );
}
