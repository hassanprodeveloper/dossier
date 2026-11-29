import type { Metadata } from "next";
import Link from "next/link";

import { PageHeader } from "@/components/page-header";
import { prisma } from "@/lib/prisma";
import { requireIntel } from "@/modules/intel/guard";
import { pathStepsSchema } from "@/modules/intel/path/schema";
import { loadIntelConfig } from "@/modules/intel/settings";
import { matchProfileId } from "@/modules/intel/views";

import { RegenerateButton } from "./regenerate-button";

export const metadata: Metadata = { title: "Learning path" };

export default async function PathPage() {
  await requireIntel();
  const profileId = await matchProfileId((await loadIntelConfig()).profileId);
  const latest = await prisma.intelLearningPath.findFirst({ where: { profileId }, orderBy: { generatedAt: "desc" } });
  const steps = latest ? pathStepsSchema.catch([]).parse(latest.steps) : [];
  return (
    <>
      <PageHeader
        title="Learning path"
        description="The order to learn the skills you lack in, from what your matched jobs really ask for. It is written again when your top five gaps change, not on every fetch."
        actions={<RegenerateButton />}
      />
      <div className="flex max-w-[860px] flex-col gap-4 px-10 pb-[72px]">
        {!latest && <p className="text-field text-muted">No path yet. It&rsquo;s written once some matched jobs show gaps and a language model is available.</p>}
        {latest && (
          <>
            <p className="text-field text-pretty">{latest.summary}</p>
            <p className="text-meta text-muted">Written {latest.generatedAt.toISOString().slice(0, 10)}. Job counts are from your pool; effort is an estimate.</p>
          </>
        )}
        <ol className="flex flex-col gap-3">
          {steps.map((step, index) => (
            <li key={step.key} className="flex flex-col gap-2 rounded-panel border border-line-card bg-card p-5">
              <div className="flex items-baseline justify-between gap-3">
                <h2 className="text-lead font-medium">
                  {index + 1}. {step.skill}
                </h2>
                <span className="text-meta text-muted">
                  unlocks {step.unlocks.count} {step.unlocks.count === 1 ? "job" : "jobs"}
                  {step.unlocks.mustCount > 0 ? `, ${step.unlocks.mustCount} as a must-have` : ""}
                </span>
              </div>
              {step.why && <p className="text-field text-pretty">{step.why}</p>}
              {step.effort && <p className="text-meta text-muted">Estimated effort: {step.effort}</p>}
              {step.resources.length > 0 && (
                <ul className="flex flex-col gap-0.5 text-field">
                  {step.resources.map((resource) => (
                    <li key={resource.url}>
                      <a href={resource.url} target="_blank" rel="noreferrer noopener" className="text-primary underline">
                        {resource.title}
                      </a>
                    </li>
                  ))}
                </ul>
              )}
              <p className="text-meta">
                Unlocks:{" "}
                {step.unlocks.jobs.map((job, jobIndex) => (
                  <span key={job.id}>
                    {jobIndex > 0 ? ", " : ""}
                    <Link href={`/intel/jobs/${job.id}`} className="underline">
                      {job.title}
                    </Link>
                  </span>
                ))}
                {step.unlocks.count > step.unlocks.jobs.length ? ` and ${step.unlocks.count - step.unlocks.jobs.length} more` : ""}
              </p>
            </li>
          ))}
        </ol>
      </div>
    </>
  );
}
