import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { PageHeader } from "@/components/page-header";
import { requireIntel } from "@/modules/intel/guard";
import { loadRun } from "@/modules/intel/views";

export const metadata: Metadata = { title: "Fetch run" };

const head = "py-3 pr-5 text-label font-normal text-muted";
const seconds = (ms: number) => `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;

export default async function RunPage({ params }: PageProps<"/intel/runs/[id]">) {
  await requireIntel();
  const run = await loadRun((await params).id);
  if (!run) notFound();
  return (
    <>
      <PageHeader title="Fetch run" description={`${run.trigger === "scheduled" ? "Scheduled" : "By hand"} · ${run.status}${run.error ? ` · ${run.error}` : ""}`} breadcrumb={[{ label: "Fetch runs", href: "/intel/runs" }, { label: "This run" }]} />
      <div className="flex max-w-[960px] flex-col gap-6 px-10 pb-[72px]">
        <section aria-labelledby="sources" className="overflow-x-auto rounded-panel border border-line-card bg-card">
          <h2 id="sources" className="px-5 pt-4 text-lead font-medium">Sources</h2>
          <table className="w-full min-w-[560px] border-collapse text-left">
            <thead>
              <tr className="border-b border-line">
                <th scope="col" className={`${head} pl-5`}>Source</th>
                <th scope="col" className={head}>Status</th>
                <th scope="col" className={`${head} text-right`}>Fetched</th>
                <th scope="col" className={`${head} text-right`}>New</th>
                <th scope="col" className={`${head} text-right`}>Known</th>
                <th scope="col" className={`${head} text-right`}>Failed</th>
              </tr>
            </thead>
            <tbody>
              {run.sources.map((source) => (
                <tr key={source.id} className="border-b border-line align-top">
                  <th scope="row" className="py-3 pr-5 pl-5 text-left font-normal">
                    {source.label}
                    {source.error && <span className="block text-meta text-error-strong">{source.error}</span>}
                  </th>
                  <td className="py-3 pr-5">{source.status}</td>
                  <td className="py-3 pr-5 text-right tabular-nums">{source.fetched}</td>
                  <td className="py-3 pr-5 text-right tabular-nums">{source.created}</td>
                  <td className="py-3 pr-5 text-right tabular-nums">{source.duplicate}</td>
                  <td className="py-3 pr-5 text-right tabular-nums">{source.failed}</td>
                </tr>
              ))}
              {run.sources.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-5 py-4 text-muted">No source answered.</td>
                </tr>
              )}
            </tbody>
          </table>
        </section>
        <section aria-labelledby="timings" className="rounded-panel border border-line-card bg-card p-5">
          <h2 id="timings" className="text-lead font-medium">Time per stage</h2>
          <ul className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-field">
            {Object.entries(run.timings).map(([stage, ms]) => (
              <li key={stage}>
                <span className="text-muted">{stage}</span> {seconds(ms)}
              </li>
            ))}
            {Object.keys(run.timings).length === 0 && <li className="text-muted">Nothing timed yet.</li>}
          </ul>
        </section>
        <section aria-labelledby="calls" className="rounded-panel border border-line-card bg-card p-5">
          <h2 id="calls" className="text-lead font-medium">Language-model calls</h2>
          <p className="text-meta text-muted">
            {run.llmCalls} calls, {run.tokens.toLocaleString("en-US")} tokens where the backend reported them{run.failedCalls > 0 ? `, ${run.failedCalls} failed` : ""}.
          </p>
          <ul className="mt-2 flex flex-col gap-1 text-field">
            {run.calls.map((call) => (
              <li key={`${call.task}-${call.backend}`}>
                {call.task} · {call.backend} · {call.count} {call.count === 1 ? "call" : "calls"}, {seconds(call.ms)}
              </li>
            ))}
          </ul>
        </section>
      </div>
    </>
  );
}
