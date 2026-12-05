import type { LinkedInInsights } from "@/lib/social-insights";
import type { InsightRange } from "@/lib/social-insights-shared";
import type { SocialPlatform } from "@/lib/dashboard/types";
import StatTile from "./StatTile";
import TopPostsTable from "./TopPostsTable";

/** Shared by the dashboard's Insights page and the client portal's. */
export const insightsCard = "bg-white border border-ink/10 rounded-xl p-5";

export function postCountLabel(n: number): string {
  if (n >= 100) return "100+ posts";
  return `${n} post${n === 1 ? "" : "s"}`;
}

export function PlatformTag({ platform }: { platform: SocialPlatform }) {
  return (
    <span className="font-mono uppercase text-tag tracking-widest text-ink-subtle border border-ink/15 rounded-full px-2.5 py-1">
      {platform}
    </span>
  );
}

/** One LinkedIn Company Page: totals vs the previous period, then its posts. */
export default function LinkedInBlock({ s, range }: { s: LinkedInInsights; range: InsightRange }) {
  const cmp = `vs previous ${range} days`;
  const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-center gap-3">
        <PlatformTag platform="linkedin" />
        <h2 className="text-body-lg font-semibold">{s.label}</h2>
        <span className="text-small text-ink-subtle">
          {postCountLabel(s.postCount)} in the last {range} days
        </span>
      </header>

      <div className="grid grid-cols-2 md:grid-cols-3 2xl:grid-cols-6 gap-4">
        <StatTile label="Followers" value={s.followers} note="Current total" />
        <StatTile label="Impressions" value={s.current.impressions} previous={s.previous.impressions} comparisonLabel={cmp} />
        <StatTile label="Clicks" value={s.current.clicks} previous={s.previous.clicks} comparisonLabel={cmp} />
        <StatTile label="Likes" value={s.current.likes} previous={s.previous.likes} comparisonLabel={cmp} />
        <StatTile label="Comments" value={s.current.comments} previous={s.previous.comments} comparisonLabel={cmp} />
        <StatTile
          label="Reposts"
          value={s.current.shares}
          previous={s.previous.shares}
          comparisonLabel={cmp}
          note={s.current.impressions ? `Engagement rate ${pct(s.current.engagement)}` : undefined}
        />
      </div>

      <div className={insightsCard}>
        <p className="text-small font-semibold mb-3">
          Posts <span className="font-normal text-ink-subtle">· by impressions, organic only</span>
        </p>
        <TopPostsTable platform="linkedin" posts={s.topPosts} />
      </div>
    </section>
  );
}
