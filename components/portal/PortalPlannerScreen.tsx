import { redirect } from "next/navigation";
import { db } from "@/lib/dashboard/db";
import { can, canSeeProject, requirePortalUser } from "@/lib/portal/auth";
import { presignDownload, isStorageConfigured } from "@/lib/storage";
import { calendarMediaUrls } from "@/lib/post-thumbs";
import { clientPostView } from "@/lib/portal/post-view";
import { Card, PageHeader } from "@/components/dashboard/ui";
import PlannerCalendar from "@/components/dashboard/social/PlannerCalendar";
import { plannerDayNotes } from "@/lib/planner-day-notes";
import NeedsChangesAlert, { type FlaggedPost } from "@/components/portal/NeedsChangesAlert";
import { plannerDayLabel } from "@/lib/post-review";
import { plannerWindow } from "@/lib/portal/planner-window";
import type { ScheduledPost } from "@/lib/dashboard/types";

/**
 * The client's content planner — the same Week/Month calendar as my
 * dashboard, in client mode: they see what's coming up and what's gone out
 * for one of their projects, and (with "uploads") add final graphics onto a
 * day. Someone with uploads but not the planner only sees their own team's
 * uploads. A post that failed everywhere never shows here (it's mine to
 * fix); one that reached some platforms shows as posted there.
 */
export default async function PortalPlannerScreen({ project, month, section }: { project?: string; month?: string; section: "feed" | "stories" }) {
  const ctx = await requirePortalUser();
  if (section === "stories" && !can(ctx, "planner")) redirect("/portal/planner");
  const canView = can(ctx, "planner");
  const canUpload = can(ctx, "uploads") && isStorageConfigured;
  if (!canView && !can(ctx, "uploads")) redirect("/portal");

  const title = section === "stories" ? "Stories" : "Planner";
  const description = section === "stories"
    ? "Your Facebook and Instagram Stories — what's coming up and what's gone out."
    : canView
    ? `What's coming up and what's gone out.${canUpload ? " Add final graphics on any day — I'll write the captions and schedule them." : ""}`
    : "Your uploads and where they are. Add final graphics on any day — I'll write the captions and schedule them.";

  const { data: all } = await db.from("client_projects").select("id, name").eq("client_id", ctx.clientId).order("sort_order");
  const projects = (all ?? []).filter((p) => canSeeProject(ctx, p.id as string));
  if (projects.length === 0) {
    return (
      <>
        <PageHeader title={title} />
        <Card variant="solid" className="p-6">
          <p className="text-small text-ink-muted">There are no businesses here yet — I&apos;ll set one up for you.</p>
        </Card>
      </>
    );
  }
  const selected = projects.find((p) => p.id === project) ?? projects[0];

  // Only the days on screen, and only this side of the Posts / Stories toggle.
  const loaded = plannerWindow(month);
  const [{ data, error }, day] = await Promise.all([
    db
      .from("scheduled_posts")
      .select("*")
      .eq("project_id", selected.id)
      .filter("post_type", section === "stories" ? "eq" : "neq", "story")
      .gte("scheduled_at", `${loaded.from}T00:00:00Z`)
      .lte("scheduled_at", `${loaded.to}T23:59:59.999Z`)
      .order("scheduled_at", { ascending: true }),
    plannerDayNotes(selected.id as string),
  ]);
  // An empty calendar would read as "nothing planned".
  if (error) throw new Error(`Client portal: couldn't load the planner (${error.code}).`);
  const posts = ((data ?? []) as ScheduledPost[])
    .filter((p) => canView || p.uploaded_by_email)
    .map(clientPostView)
    .filter((p) => p !== null);
  const withUrls = await Promise.all(posts.map(async (p) => ({ ...p, ...(await calendarMediaUrls(p)) })));

  // Their uploads that need a change, across every project they can see —
  // the popup and banner above the calendar. Fixing needs "uploads".
  let flagged: FlaggedPost[] = [];
  if (canUpload) {
    const names = new Map(projects.map((p) => [p.id as string, p.name as string]));
    const { data: rows } = await db
      .from("scheduled_posts")
      .select("id, project_id, original_filename, scheduled_at, review_note, media_key")
      .in("project_id", [...names.keys()])
      .eq("status", "needs_changes")
      .not("uploaded_by_email", "is", null)
      .order("scheduled_at", { ascending: true });
    flagged = await Promise.all(
      ((rows ?? []) as Pick<ScheduledPost, "id" | "project_id" | "original_filename" | "scheduled_at" | "review_note" | "media_key">[]).map(async (r) => ({
        id: r.id,
        project_id: r.project_id,
        projectName: names.get(r.project_id) ?? "",
        original_filename: r.original_filename,
        dayLabel: plannerDayLabel(r.scheduled_at),
        review_note: r.review_note ?? null,
        imageUrl: await presignDownload(r.media_key).catch(() => null),
      }))
    );
  }

  return (
    <>
      <PageHeader title={title} description={description} />
      {can(ctx, "uploads") && !isStorageConfigured && (
        <Card variant="solid" className="p-5 mb-5">
          <p className="text-small text-ink-muted">Uploads aren&apos;t available right now — please send graphics to me directly.</p>
        </Card>
      )}
      <NeedsChangesAlert posts={flagged} />
      <PlannerCalendar
        mode="client"
        canUpload={canUpload}
        clientCan={{ edit: can(ctx, "edit_posts"), publish: can(ctx, "publish_posts") }}
        plannerPath={section === "stories" ? "/portal/stories" : "/portal/planner"}
        section={section}
        switchPaths={{ feed: "/portal/planner", stories: canView ? "/portal/stories" : null }}
        projects={projects.map((p) => ({ id: p.id as string, label: p.name as string, name: p.name as string, client: "", client_id: ctx.clientId }))}
        selectedProjectId={selected.id as string}
        posts={withUrls}
        loaded={loaded}
        connectedPlatforms={[]}
        dayNotes={day.notes}
        weatherCity={day.city}
      />
    </>
  );
}
