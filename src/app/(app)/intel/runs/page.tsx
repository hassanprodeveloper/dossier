import type { Metadata } from "next";
import Link from "next/link";

import { PageHeader } from "@/components/page-header";
import { findLatestJob } from "@/lib/jobs/runner";
import { INTEL_RUN_KEY } from "@/modules/intel/jobs";
import { requireIntel } from "@/modules/intel/guard";
import { listRuns } from "@/modules/intel/views";

import { FetchNow } from "./fetch-now";

export const metadata: Metadata = { title: "Fetch runs" };

const head = "py-3 pr-5 text-label font-normal text-muted";

export default async function RunsPage() {
  await requireIntel();
  const [runs, latest] = await Promise.all([listRuns(), findLatestJob(INTEL_RUN_KEY)]);
  const running = latest && (latest.status === "QUEUED" || latest.status === "RUNNING") ? latest.id : null;
  return (
    <>
      <PageHeader
        title="Fetch runs"
        description="Every fetch, scheduled or by hand: what each source gave, how much was new and how much was already known."
        actions={<FetchNow runningJobId={running} />}
      />
      <div className="max-w-[960px] px-10 pb-[72px]">
        <div className="overflow-x-auto rounded-panel border border-line-card bg-card">
          <table className="w-full min-w-[640px] border-collapse text-left">
            <caption className="sr-only">Fetch runs, newest first</caption>
            <thead>
              <tr className="border-b border-line">
                <th scope="col" className={`${head} pl-5`}>Started</th>
                <th scope="col" className={head}>How</th>
                <th scope="col" className={head}>Status</th>
                <th scope="col" className={`${head} text-right`}>New</th>
                <th scope="col" className={`${head} text-right`}>Known</th>
                <th scope="col" className={`${head} text-right`}>Failed</th>
                <th scope="col" className={`${head} text-right`}>AI calls</th>
              </tr>
            </thead>
            <tbody>
              {runs.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-5 py-6 text-muted">No fetch yet. The first one starts at the next scheduled hour, or press Fetch now.</td>
                </tr>
              )}
              {runs.map((run) => (
                <tr key={run.id} className="border-b border-line">
                  <td className="py-3 pr-5 pl-5">
                    <Link href={`/intel/runs/${run.id}`} className="text-primary underline">
                      {run.startedAt.toISOString().replace("T", " ").slice(0, 16)} UTC
                    </Link>
                  </td>
                  <td className="py-3 pr-5">{run.trigger}</td>
                  <td className="py-3 pr-5">{run.status}</td>
                  <td className="py-3 pr-5 text-right tabular-nums">{run.created}</td>
                  <td className="py-3 pr-5 text-right tabular-nums">{run.duplicate}</td>
                  <td className="py-3 pr-5 text-right tabular-nums">{run.failed}</td>
                  <td className="py-3 pr-5 text-right tabular-nums">{run.llmCalls}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
