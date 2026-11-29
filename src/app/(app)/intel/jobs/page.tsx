import type { Metadata } from "next";
import Link from "next/link";

import { PageHeader } from "@/components/page-header";
import { requireIntel } from "@/modules/intel/guard";
import { listJobs } from "@/modules/intel/views";

export const metadata: Metadata = { title: "Job pool" };

const head = "py-3 pr-5 text-label font-normal text-muted";
const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";

export default async function JobsPage({ searchParams }: PageProps<"/intel/jobs">) {
  await requireIntel();
  const params = await searchParams;
  const status = one(params.status) === "closed" ? "closed" : one(params.status) === "all" ? "all" : "open";
  const q = one(params.q).trim().slice(0, 100);
  const page = Math.max(1, Number.parseInt(one(params.page), 10) || 1);
  const { jobs, total, pages } = await listJobs({ status, q, page });
  const link = (changes: Record<string, string>) => {
    const next = new URLSearchParams({ status, ...(q ? { q } : {}), page: String(page), ...changes });
    return `/intel/jobs?${next}`;
  };
  return (
    <>
      <PageHeader title="Job pool" description={`${total} ${status === "all" ? "" : status} ${total === 1 ? "job" : "jobs"}. The same job posted on several sites is one row, with every source on its page.`} />
      <div className="flex max-w-[1040px] flex-col gap-3 px-10 pb-[72px]">
        <form className="flex flex-wrap items-center gap-3" action="/intel/jobs">
          <input name="q" defaultValue={q} placeholder="Title or company" aria-label="Search the pool" className="h-9 rounded-control border border-line-control bg-input px-3 text-field" />
          <select name="status" defaultValue={status} aria-label="Status" className="h-9 rounded-control border border-line-control bg-input px-2 text-field">
            <option value="open">Open</option>
            <option value="closed">Closed</option>
            <option value="all">All</option>
          </select>
          <button type="submit" className="h-9 rounded-control border border-line-control bg-input px-3 text-field hover:bg-hover">Filter</button>
        </form>
        <div className="overflow-x-auto rounded-panel border border-line-card bg-card">
          <table className="w-full min-w-[760px] border-collapse text-left">
            <caption className="sr-only">Jobs in the pool</caption>
            <thead>
              <tr className="border-b border-line">
                <th scope="col" className={`${head} pl-5`}>Job</th>
                <th scope="col" className={head}>Where</th>
                <th scope="col" className={head}>Type</th>
                <th scope="col" className={head}>Listed on</th>
                <th scope="col" className={`${head} text-right`}>Match</th>
              </tr>
            </thead>
            <tbody>
              {jobs.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-5 py-6 text-muted">Nothing here yet. Run a fetch from Fetch runs.</td>
                </tr>
              )}
              {jobs.map((job) => (
                <tr key={job.id} className="border-b border-line align-top">
                  <th scope="row" className="py-3 pr-5 pl-5 text-left font-normal">
                    <Link href={`/intel/jobs/${job.id}`} className="font-medium text-ink underline-offset-2 hover:underline">{job.title}</Link>
                    <span className="block text-meta text-muted">{job.company}</span>
                  </th>
                  <td className="py-3 pr-5">{[job.place, job.remote ? "Remote" : ""].filter(Boolean).join(" · ") || "—"}</td>
                  <td className="py-3 pr-5">{job.employmentType}</td>
                  <td className="py-3 pr-5">{job.sources.join(", ")}</td>
                  <td className="py-3 pr-5 text-right tabular-nums">{job.score ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {pages > 1 && (
          <nav aria-label="Pages" className="flex items-center gap-4 text-field">
            {page > 1 && <Link href={link({ page: String(page - 1) })} className="text-primary underline">Previous</Link>}
            <span className="text-muted">Page {page} of {pages}</span>
            {page < pages && <Link href={link({ page: String(page + 1) })} className="text-primary underline">Next</Link>}
          </nav>
        )}
      </div>
    </>
  );
}
