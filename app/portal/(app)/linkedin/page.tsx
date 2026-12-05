import { requirePortalFeature } from "@/lib/portal/auth";
import { activeProject } from "@/lib/portal/active-project";
import { portalLinkedInState } from "@/lib/portal/linkedin";
import PortalLinkedIn from "@/components/portal/PortalLinkedIn";

export const dynamic = "force-dynamic";
export const metadata = { title: "LinkedIn Pages" };

/** Connect the client's own LinkedIn and choose which Company Pages the
 *  planner posts to (lib/portal/linkedin.ts). */
export default async function PortalLinkedInPage({ searchParams }: { searchParams: Promise<{ connected?: string; error?: string }> }) {
  const ctx = await requirePortalFeature("linkedin");
  const [{ connected, error }, state, { active }] = await Promise.all([searchParams, portalLinkedInState(ctx), activeProject(ctx)]);

  return (
    <>
      <h1 className="font-serif italic text-h2">LinkedIn Pages</h1>
      <p className="text-body text-ink-muted mt-2 max-w-2xl">
        Sign in with the LinkedIn profile that is an admin of your Company Page, then choose which Pages the planner may post to. You can remove a
        Page, or the whole LinkedIn login, at any time.
      </p>
      <PortalLinkedIn
        state={state}
        defaultProjectId={active?.id ?? state.projects[0]?.id ?? null}
        justConnected={connected === "1"}
        error={error ? error.slice(0, 300) : null}
      />
    </>
  );
}
