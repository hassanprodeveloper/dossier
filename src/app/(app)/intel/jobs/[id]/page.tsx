import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { PageHeader } from "@/components/page-header";
import { requireIntel } from "@/modules/intel/guard";
import { FACT_FIELDS, profileOf, type Source } from "@/modules/intel/research/schema";
import { backendFor } from "@/modules/intel/config";
import { loadIntelConfig } from "@/modules/intel/settings";
import { gapsOf, loadJob, matchProfileId, stringsOf } from "@/modules/intel/views";

export const metadata: Metadata = { title: "Job" };

export default async function JobPage({ params }: PageProps<"/intel/jobs/[id]">) {
  await requireIntel();
  const job = await loadJob((await params).id);
  if (!job) notFound();
  const config = await loadIntelConfig();
  const profileId = await matchProfileId(config.profileId);
  const researchOff = backendFor(config, "company-research") === "dossier";
  const match = job.matches.find((entry) => entry.profileId === profileId) ?? null;
  const gaps = match ? gapsOf(match.gaps) : [];
  const mustHave = gaps.filter((gap) => gap.severity === "must");
  const niceToHave = gaps.filter((gap) => gap.severity === "nice");
  const profile = job.companyRow?.status === "done" ? profileOf(job.companyRow.profile) : null;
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
        <section aria-labelledby="company" className="rounded-panel border border-line-card bg-card p-5">
          <h2 id="company" className="text-lead font-medium">About {job.company}</h2>
          {!job.companyRow && (
            <p className="mt-2 text-field text-muted">
              {researchOff ? "Company research is off: it needs a backend that can search the web. Choose the Claude Code CLI for it in Settings." : "Companies are researched for matched jobs, after each fetch."}
            </p>
          )}
          {job.companyRow?.status === "failed" && <p className="mt-2 text-field text-muted">It couldn&rsquo;t be researched: {job.companyRow.error}</p>}
          {job.companyRow?.status === "pending" && <p className="mt-2 text-field text-muted">Waiting to be researched.</p>}
          {profile && (
            <div className="mt-2 flex flex-col gap-3 text-field">
              {profile.website && (
                <p>
                  <a href={profile.website} target="_blank" rel="noreferrer noopener" className="text-primary underline">
                    {profile.website}
                  </a>
                </p>
              )}
              {FACT_FIELDS.map(({ key, label }) => {
                const fact = profile[key];
                return (
                  <div key={key}>
                    <h3 className="font-medium">{label}</h3>
                    {fact ? (
                      <>
                        <p className="text-pretty">{Array.isArray(fact.value) ? fact.value.join(", ") : fact.value}</p>
                        <SourceLinks sources={fact.sources} />
                      </>
                    ) : (
                      <p className="text-muted">Unknown: no source found.</p>
                    )}
                  </div>
                );
              })}
              {profile.recentNews.length > 0 && (
                <div>
                  <h3 className="font-medium">Recent news</h3>
                  <ul className="flex flex-col gap-1">
                    {profile.recentNews.map((item) => (
                      <li key={item.summary}>
                        {item.date ? `${item.date}: ` : ""}
                        {item.summary} <SourceLinks sources={item.sources} />
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {job.companyRow?.researchedAt && <p className="text-meta text-muted">Researched {job.companyRow.researchedAt.toISOString().slice(0, 10)}. Sources marked &ldquo;not checked&rdquo; couldn&rsquo;t be opened to confirm they mention the company.</p>}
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

function SourceLinks({ sources }: { sources: Source[] }) {
  return (
    <span className="text-meta text-muted">
      {sources.map((source, index) => (
        <span key={source.url}>
          {index > 0 ? " · " : "Source: "}
          <a href={source.url} target="_blank" rel="noreferrer noopener" className="text-primary underline">
            {new URL(source.url).hostname.replace(/^www\./, "")}
          </a>
          {source.verified ? "" : " (not checked)"}
        </span>
      ))}
    </span>
  );
}
