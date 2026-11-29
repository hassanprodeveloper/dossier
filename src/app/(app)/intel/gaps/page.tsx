import type { Metadata } from "next";
import Link from "next/link";

import { PageHeader } from "@/components/page-header";
import { requireIntel } from "@/modules/intel/guard";
import { loadGapsView } from "@/modules/intel/skills/aggregate";
import { loadIntelConfig } from "@/modules/intel/settings";
import { Sparkline } from "@/modules/intel/ui/sparkline";
import { matchProfileId } from "@/modules/intel/views";

export const metadata: Metadata = { title: "Skill gaps" };

const head = "py-3 pr-5 text-label font-normal text-muted";

export default async function GapsPage() {
  await requireIntel();
  const config = await loadIntelConfig();
  const { gaps, listedJobs, weeks } = await loadGapsView(await matchProfileId(config.profileId));
  return (
    <>
      <PageHeader
        title="Skill gaps"
        description={`What you lack across your ${listedJobs} open matched ${listedJobs === 1 ? "job" : "jobs"}, ranked by demand: how many jobs ask for it, weighted by how well each job matches you and how recent it is.`}
      />
      <div className="max-w-[1000px] px-10 pb-[72px]">
        <div className="overflow-x-auto rounded-panel border border-line-card bg-card">
          <table className="w-full min-w-[720px] border-collapse text-left">
            <caption className="sr-only">Skill gaps, most in demand first</caption>
            <thead>
              <tr className="border-b border-line">
                <th scope="col" className={`${head} pl-5`}>Skill</th>
                <th scope="col" className={`${head} text-right`}>Jobs</th>
                <th scope="col" className={`${head} text-right`}>Must-have</th>
                <th scope="col" className={head}>Last {weeks.length} weeks</th>
                <th scope="col" className={head}>Asked for by</th>
              </tr>
            </thead>
            <tbody>
              {gaps.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-5 py-6 text-muted">No gaps to show: no job is matched yet, or you cover what the matched ones ask for.</td>
                </tr>
              )}
              {gaps.map((gap) => (
                <tr key={gap.key} className="border-b border-line align-top">
                  <th scope="row" className="py-3 pr-5 pl-5 text-left font-medium">{gap.name}</th>
                  <td className="py-3 pr-5 text-right tabular-nums">{gap.jobCount}</td>
                  <td className="py-3 pr-5 text-right tabular-nums">{gap.mustCount}</td>
                  <td className="py-3 pr-5">
                    <Sparkline values={gap.series} label={`${gap.name}: jobs asking for it each week, from ${gap.series[0]} to ${gap.series.at(-1)}`} />
                  </td>
                  <td className="py-3 pr-5 text-meta">
                    {gap.jobs.slice(0, 3).map((job, index) => (
                      <span key={job.id}>
                        {index > 0 ? ", " : ""}
                        <Link href={`/intel/jobs/${job.id}`} className="underline">
                          {job.title}
                        </Link>
                      </span>
                    ))}
                    {gap.jobs.length > 3 ? ` and ${gap.jobs.length - 3} more` : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
