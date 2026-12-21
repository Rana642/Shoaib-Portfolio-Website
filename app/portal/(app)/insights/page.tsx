import Link from "next/link";
import { requirePortalFeature } from "@/lib/portal/auth";
import { activeProject } from "@/lib/portal/active-project";
import { getProjectInsights, type InsightsError, type LinkedInInsights } from "@/lib/social-insights";
import { INSIGHT_RANGES, parseInsightRange } from "@/lib/social-insights-shared";
import { Card } from "@/components/dashboard/ui";
import LinkedInBlock, { PlatformTag } from "@/components/dashboard/social/insights/LinkedInBlock";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";
export const metadata = { title: "Insights" };

/** How the client's connected LinkedIn Company Pages are doing, for the
 *  project chosen in the sidebar — the same figures as the dashboard's. */
export default async function PortalInsightsPage({ searchParams }: { searchParams: Promise<{ range?: string }> }) {
  const ctx = await requirePortalFeature("reports");
  const [{ range: rangeParam }, { active }] = await Promise.all([searchParams, activeProject(ctx)]);
  const range = parseInsightRange(rangeParam);
  const sections = active
    ? (await getProjectInsights(active.id, range)).filter((s): s is LinkedInInsights | InsightsError => s.platform === "linkedin")
    : [];

  return (
    <>
      <h1 className="font-serif italic text-h2">Insights</h1>
      <p className="text-body text-ink-muted mt-2 max-w-2xl">
        Followers, impressions, clicks and posts of your LinkedIn Company Pages{active ? ` for ${active.name}` : ""}.
      </p>

      <div role="group" aria-label="Date range" className="inline-flex items-center gap-1 rounded-lg border border-ink/15 p-1 mt-6 mb-8">
        {INSIGHT_RANGES.map((r) => (
          <Link
            key={r}
            href={`/portal/insights?range=${r}`}
            aria-current={range === r ? "page" : undefined}
            className={cn("rounded-md px-3 py-1.5 text-small", range === r ? "bg-ink text-cloud" : "text-ink-muted hover:bg-ink/5")}
          >
            Last {r} days
          </Link>
        ))}
      </div>

      {sections.length === 0 ? (
        <Card variant="solid" className="p-6">
          <p className="text-small text-ink-muted">
            No LinkedIn Company Page on this business yet.
            {ctx.features.includes("linkedin") && (
              <>
                {" "}
                <Link href="/portal/linkedin" className="underline">
                  Connect one
                </Link>{" "}
                first.
              </>
            )}
          </p>
        </Card>
      ) : (
        <div className="space-y-14">
          {sections.map((s, i) =>
            "error" in s ? (
              <section key={i} className="space-y-3">
                <header className="flex flex-wrap items-center gap-3">
                  <PlatformTag platform={s.platform} />
                  <h2 className="text-body-lg font-semibold">{s.label}</h2>
                </header>
                <p className="text-small text-red-700 bg-white border border-red-600/20 rounded-xl p-5">
                  Couldn&apos;t load insights: {s.error} If this keeps happening, connect LinkedIn again.
                </p>
              </section>
            ) : (
              <LinkedInBlock key={i} s={s} range={range} />
            )
          )}
        </div>
      )}
      <p className="text-tag text-ink-subtle mt-12">From LinkedIn&apos;s Community Management API. LinkedIn reports most figures with up to a day&apos;s delay.</p>
    </>
  );
}
