"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { toastResult } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useJob } from "@/hooks/use-job";
import type { SiteView } from "@/modules/intel/sites/store";

import { addSiteAction, relearnSite, removeSite, setSiteEnabled } from "../actions";

const STATUS: Record<string, string> = { learning: "Learning…", ready: "Ready", broken: "Needs attention" };

/** A site being learned follows its job, and the page refreshes when it ends. */
function Learning({ jobId }: { jobId: string }) {
  const router = useRouter();
  const job = useJob(jobId, 0, (update) => {
    if (update.status === "DONE" || update.status === "FAILED") router.refresh();
  });
  return (
    <span className="text-meta text-muted" aria-live="polite">
      {job?.status === "FAILED" ? (job.error ?? "It failed.") : (job?.step ?? "Starting…")}
    </span>
  );
}

function SiteCard({ site, learningJob, strategies }: { site: SiteView; learningJob: string | null; strategies: Record<string, string> }) {
  const router = useRouter();
  const [job, setJob] = useState<string | null>(learningJob);
  const [pending, start] = useTransition();
  const run = (work: () => Promise<unknown>) =>
    start(async () => {
      await work();
      router.refresh();
    });
  return (
    <Card className="flex flex-col gap-2 p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="min-w-0">
          <h3 className="truncate text-lead font-medium">{site.name || site.host}</h3>
          <a href={site.url} target="_blank" rel="noreferrer noopener" className="block truncate text-meta text-muted underline">
            {site.url}
          </a>
        </div>
        <span className="text-meta">{STATUS[site.status] ?? site.status}</span>
      </div>
      {site.status === "learning" && job && <Learning jobId={job} />}
      {site.strategy && (
        <p className="text-meta text-muted">
          {strategies[site.strategy] ?? site.strategy}
          {site.fetchWith === "opencli" ? " · read in your browser through OpenCLI" : ""} · {site.jobs} {site.jobs === 1 ? "job" : "jobs"} found
          {site.lastRunAt ? ` · last read ${site.lastRunAt.toISOString().slice(0, 10)}` : ""}
        </p>
      )}
      {site.notes && <p className="text-meta text-pretty text-muted">{site.notes}</p>}
      {site.lastError && site.status !== "learning" && <p className="text-meta text-error-strong">{site.lastError}</p>}
      <div className="flex flex-wrap gap-3">
        <Button
          variant="secondary"
          size="sm"
          disabled={pending || site.status === "learning"}
          onClick={() =>
            run(async () => {
              const result = toastResult(await relearnSite({ siteId: site.id }));
              if (result.ok) setJob(result.data.jobId);
            })
          }
        >
          {site.status === "ready" ? "Learn again" : "Try again"}
        </Button>
        {site.status === "ready" && (
          <Button variant="text" size="sm" disabled={pending} onClick={() => run(async () => void toastResult(await setSiteEnabled({ siteId: site.id, enabled: !site.enabled })))}>
            {site.enabled ? "Pause" : "Resume"}
          </Button>
        )}
        <Button variant="danger-text" size="sm" disabled={pending} onClick={() => run(async () => void toastResult(await removeSite({ siteId: site.id })))}>
          Remove
        </Button>
      </div>
    </Card>
  );
}

export function SitesScreen({ sites, learningJobs, strategies }: { sites: SiteView[]; learningJobs: Record<string, string | null>; strategies: Record<string, string> }) {
  const router = useRouter();
  const [url, setUrl] = useState("");
  const [pending, start] = useTransition();
  return (
    <div className="flex max-w-[760px] flex-col gap-5 px-10 pb-[72px]">
      <form
        className="flex items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          start(async () => {
            const result = toastResult(await addSiteAction({ url }));
            if (result.ok) {
              setUrl("");
              router.refresh();
            }
          });
        }}
      >
        <Input className="flex-1" label="Address of a page that lists jobs" placeholder="careers.example.com/jobs" value={url} onChange={(event) => setUrl(event.target.value)} hint="LinkedIn, Indeed and a few other sites don't allow automatic reading; use a job portal with an API for those." />
        <Button type="submit" variant="primary" disabled={pending || !url.trim()}>
          Add and learn
        </Button>
      </form>
      {sites.length === 0 && <p className="text-field text-muted">No sites yet. The built-in job portals are read on every fetch; sites you add are read as well.</p>}
      {sites.map((site) => (
        <SiteCard key={site.id} site={site} learningJob={learningJobs[site.id] ?? null} strategies={strategies} />
      ))}
    </div>
  );
}
