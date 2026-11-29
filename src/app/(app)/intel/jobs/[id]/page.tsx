import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { PageHeader } from "@/components/page-header";
import { requireIntel } from "@/modules/intel/guard";
import { loadIntelConfig } from "@/modules/intel/settings";
import { gapsOf, loadJob, matchProfileId, stringsOf } from "@/modules/intel/views";

export const metadata: Metadata = { title: "Job" };

export default async function JobPage({ params }: PageProps<"/intel/jobs/[id]">) {
  await requireIntel();
  const job = await loadJob((await params).id);
  if (!job) notFound();
  const profileId = await matchProfileId((await loadIntelConfig()).profileId);
  const match = job.matches.find((entry) => entry.profileId === profileId) ?? null;
  const gaps = match ? gapsOf(match.gaps) : [];
  const mustHave = gaps.filter((gap) => gap.severity === "must");
  const niceToHave = gaps.filter((gap) => gap.severity === "nice");
  return (
    <>
      <PageHeader
        title={job.title}
        description={`${job.company}${job.place ? ` · ${job.place}` : ""}${job.remote ? " · Remote" : ""} · ${job.employmentType} · ${job.status}`}
        breadcrumb={[{ label: "Job pool", href: "/intel/jobs" }, { label: job.title }]}
      />
      <div className="flex max-w-[860px] flex-col gap-6 px-10 pb-[72px]">
        <section aria-labelledby="fit" className="rounded-panel border border-line-card bg-card p-5">
          <h2 id="fit" className="text-lead font-medium">How you fit</h2>
          {!match && <p className="mt-2 text-field text-muted">Not matched yet. Jobs are matched after each fetch.</p>}
          {match?.filteredOut && <p className="mt-2 text-field text-muted">Left out by your filters: {match.filteredOut}</p>}
          {match && !match.filteredOut && (
            <div className="mt-2 flex flex-col gap-3 text-field">
              <p>
                <span className="font-serif text-title tabular-nums">{match.score}</span> <span className="text-muted">of 100{match.listedAt ? " · listed as a match" : ""}</span>
              </p>
              <div>
                <h3 className="font-medium">Skills you have</h3>
                <p className="text-muted">{stringsOf(match.matched).join(", ") || "None of the skills it asks for were found in your profile."}</p>
              </div>
              <div>
                <h3 className="font-medium">Skill gaps</h3>
                {gaps.length === 0 && <p className="text-muted">None: you cover what it asks for.</p>}
                {mustHave.length > 0 && (
                  <p>
                    <span className="text-muted">Must-have: </span>
                    {mustHave.map((gap) => gap.name).join(", ")}
                  </p>
                )}
                {niceToHave.length > 0 && (
                  <p>
                    <span className="text-muted">Nice to have: </span>
                    {niceToHave.map((gap) => gap.name).join(", ")}
                  </p>
                )}
              </div>
            </div>
          )}
        </section>
        <section aria-labelledby="sources" className="rounded-panel border border-line-card bg-card p-5">
          <h2 id="sources" className="text-lead font-medium">
            Listed on {job.postings.length} {job.postings.length === 1 ? "source" : "sources"}
          </h2>
          <ul className="mt-3 flex flex-col gap-3">
            {job.postings.map((posting) => (
              <li key={posting.id} className="flex flex-col gap-0.5 text-field">
                <span className="font-medium">{posting.via || posting.source}</span>
                <span className="text-meta text-muted">
                  {posting.title} · first seen {posting.firstSeenAt.toISOString().slice(0, 10)}
                  {posting.postedAt ? ` · posted ${posting.postedAt.toISOString().slice(0, 10)}` : ""}
                  {posting.salary ? ` · ${posting.salary}` : ""}
                </span>
                {posting.url && (
                  <a href={posting.url} target="_blank" rel="noreferrer noopener" className="w-fit text-primary underline">
                    Open the posting
                  </a>
                )}
              </li>
            ))}
          </ul>
        </section>
        <section aria-labelledby="description" className="rounded-panel border border-line-card bg-card p-5">
          <h2 id="description" className="text-lead font-medium">Description</h2>
          <p className="mt-2 text-field whitespace-pre-wrap text-pretty">{job.description || "No description."}</p>
        </section>
      </div>
    </>
  );
}
