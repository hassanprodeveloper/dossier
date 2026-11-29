import type { Metadata } from "next";
import Link from "next/link";

import { PageHeader } from "@/components/page-header";
import { requireIntel } from "@/modules/intel/guard";
import { loadIntelConfig } from "@/modules/intel/settings";
import { listMatched, matchProfileId } from "@/modules/intel/views";

import { SaveButton } from "./save-button";

export const metadata: Metadata = { title: "Matched jobs" };

export default async function MatchedPage() {
  await requireIntel();
  const config = await loadIntelConfig();
  const matches = await listMatched(await matchProfileId(config.profileId));
  return (
    <>
      <PageHeader
        title="Matched jobs"
        description={`Open jobs scoring at least ${config.threshold} against your skills, after your filters (remote anywhere, on-site in ${config.filters.onsitePlaces.join(", ") || "no place"}). Change the threshold in Settings.`}
      />
      <div className="flex max-w-[860px] flex-col gap-3 px-10 pb-[72px]">
        {matches.length === 0 && <p className="text-field text-muted">Nothing matches yet. Jobs are matched after each fetch, once your profile&rsquo;s levels are chosen.</p>}
        {matches.map((match) => (
          <article key={match.jobId} className="flex flex-col gap-2 rounded-panel border border-line-card bg-card p-5">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <Link href={`/intel/jobs/${match.jobId}`} className="text-lead font-medium hover:underline">
                  {match.title}
                </Link>
                <p className="text-meta text-muted">
                  {match.company}
                  {match.place ? ` · ${match.place}` : ""}
                  {match.remote ? " · Remote" : ""} · {match.employmentType} · {match.sources.join(", ")}
                </p>
              </div>
              <span className="font-serif text-title tabular-nums" aria-label={`Score ${match.score} of 100`}>
                {match.score}
              </span>
            </div>
            {match.matched.length > 0 && <p className="text-meta">You have: {match.matched.slice(0, 8).join(", ")}</p>}
            {match.gaps.length > 0 && (
              <p className="text-meta text-muted">
                Missing: {match.gaps.slice(0, 6).map((gap) => `${gap.name}${gap.severity === "must" ? " (must-have)" : ""}`).join(", ")}
              </p>
            )}
            {match.canSave && (
              <div>
                <SaveButton jobId={match.jobId} />
              </div>
            )}
          </article>
        ))}
      </div>
    </>
  );
}
