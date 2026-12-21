import PortalGoogleBusiness from "@/components/portal/PortalGoogleBusiness";
import { Card } from "@/components/dashboard/ui";
import { activeProject } from "@/lib/portal/active-project";
import { requirePortalFeature } from "@/lib/portal/auth";
import { portalGbpState } from "@/lib/portal/google-business";

export const dynamic = "force-dynamic";
export const metadata = { title: "Google Business" };

/** Connect the client's own Google account and choose the Business Profile
 *  the planner posts to (lib/portal/google-business.ts). */
export default async function PortalGoogleBusinessPage({ searchParams }: { searchParams: Promise<{ connected?: string; error?: string }> }) {
  const ctx = await requirePortalFeature("google_business");
  const [{ connected, error }, { active }] = await Promise.all([searchParams, activeProject(ctx)]);
  return (
    <>
      <h1 className="font-serif italic text-h2">Google Business</h1>
      <p className="text-body text-ink-muted mt-2 max-w-2xl">
        Sign in with the Google account that manages your Business Profile. I use it to publish your planned posts there and to read and answer
        your reviews. You can remove it at any time.
      </p>
      {active ? (
        <PortalGoogleBusiness
          key={active.id}
          project={active}
          state={await portalGbpState(ctx, active.id)}
          justConnected={connected === "1"}
          error={typeof error === "string" ? error.slice(0, 300) : null}
        />
      ) : (
        <Card variant="solid" className="p-6 mt-8">
          <p className="text-small text-ink-muted">There are no businesses here yet — I&apos;ll set one up for you.</p>
        </Card>
      )}
    </>
  );
}
