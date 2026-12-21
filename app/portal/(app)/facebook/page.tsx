import PortalFacebook from "@/components/portal/PortalFacebook";
import { activeProject } from "@/lib/portal/active-project";
import { requirePortalFeature } from "@/lib/portal/auth";
import { portalFacebookState } from "@/lib/portal/facebook";

export const dynamic = "force-dynamic";
export const metadata = { title: "Facebook and Instagram" };

/** Connect the client's own Facebook profile and choose which Pages the
 *  planner posts to (lib/portal/facebook.ts). */
export default async function PortalFacebookPage({ searchParams }: { searchParams: Promise<{ connected?: string; error?: string }> }) {
  const ctx = await requirePortalFeature("facebook");
  const [{ connected, error }, state, { active }] = await Promise.all([searchParams, portalFacebookState(ctx), activeProject(ctx)]);
  return (
    <>
      <h1 className="font-serif italic text-h2">Facebook and Instagram</h1>
      <p className="text-body text-ink-muted mt-2 max-w-2xl">
        Sign in with the Facebook profile that manages your Pages, then choose which Pages the planner may post to. An Instagram business account
        linked to a Page is added with it.
      </p>
      <PortalFacebook
        state={state}
        defaultProjectId={active?.id ?? state.projects[0]?.id ?? null}
        justConnected={connected === "1"}
        error={typeof error === "string" ? error.slice(0, 300) : null}
      />
    </>
  );
}
