import type { Metadata } from "next";

import { PageHeader } from "@/components/page-header";
import { requireIntel } from "@/modules/intel/guard";
import { loadMarketView } from "@/modules/intel/skills/aggregate";
import type { SkillTrend } from "@/modules/intel/skills/rank";
import { loadIntelConfig } from "@/modules/intel/settings";
import { Sparkline } from "@/modules/intel/ui/sparkline";
import { matchProfileId } from "@/modules/intel/views";

export const metadata: Metadata = { title: "Market skills" };

const change = (trend: SkillTrend) => (trend.change === Infinity ? "new" : `${trend.change > 0 ? "+" : ""}${Math.round(trend.change * 100)}%`);

function TrendList({ title, trends, empty }: { title: string; trends: readonly SkillTrend[]; empty: string }) {
  return (
    <section aria-label={title} className="rounded-panel border border-line-card bg-card p-5">
      <h2 className="text-lead font-medium">{title}</h2>
      {trends.length === 0 && <p className="mt-2 text-field text-muted">{empty}</p>}
      <ul className="mt-2 flex flex-col gap-2">
        {trends.slice(0, 12).map((trend) => (
          <li key={trend.key} className="flex items-center justify-between gap-3 text-field">
            <span className="min-w-0 truncate font-medium">{trend.label}</span>
            <span className="flex items-center gap-3">
              <span className="text-meta text-muted tabular-nums">{change(trend)}</span>
              <Sparkline values={trend.series} label={`${trend.label}: jobs asking for it each week`} width={80} />
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default async function SkillsPage() {
  await requireIntel();
  const config = await loadIntelConfig();
  const market = await loadMarketView(await matchProfileId(config.profileId));
  const top = [...market.all].sort((a, b) => b.recent - a.recent).slice(0, 12);
  return (
    <>
      <PageHeader title="Market skills" description="What the whole pool asks for, not only your matches: the last four weeks against the four before. Skills are found in each job's text." />
      <div className="flex max-w-[860px] flex-col gap-4 px-10 pb-[72px]">
        {!market.enoughHistory && (
          <p className="rounded-panel border border-line-card bg-card p-5 text-field text-muted" role="status">
            Trends need at least two windows of data, and this pool has {market.weeksWithData} {market.weeksWithData === 1 ? "week" : "weeks"} so far. The lists below fill in as fetches add weeks.
          </p>
        )}
        <TrendList title="Rising" trends={market.rising} empty="No skill is clearly rising yet." />
        <TrendList title="Declining" trends={market.declining} empty="No skill is clearly declining yet." />
        <TrendList title="Your skills losing demand" trends={market.losing} empty={market.profileSkills.length === 0 ? "Add skills to your profile to see which of them are losing demand." : "None of your skills is losing demand."} />
        <section aria-label="Most asked for" className="rounded-panel border border-line-card bg-card p-5">
          <h2 className="text-lead font-medium">Most asked for now</h2>
          <ul className="mt-2 flex flex-col gap-2">
            {top.map((trend) => (
              <li key={trend.key} className="flex items-center justify-between gap-3 text-field">
                <span className="font-medium">{trend.label}</span>
                <span className="flex items-center gap-3">
                  <span className="text-meta text-muted tabular-nums">{trend.recent.toFixed(1)} jobs a week</span>
                  <Sparkline values={trend.series} label={`${trend.label}: jobs asking for it each week`} width={80} />
                </span>
              </li>
            ))}
            {top.length === 0 && <li className="text-field text-muted">Nothing yet. Run a fetch.</li>}
          </ul>
        </section>
      </div>
    </>
  );
}
