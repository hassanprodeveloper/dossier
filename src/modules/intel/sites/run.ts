import "server-only";

import { z } from "zod";

import { LlmError } from "../llm";
import { detailText, jobLinks, jobsFromJsonLd, jobsFromList, absolute } from "./extract";
import type { Fetcher } from "./fetchers";
import { listingPages, type SiteJob, type SiteRecipe } from "./recipe";
import { cityKey, detectEmploymentType, titleKey } from "../pool/text";

/** Job pages read after a list, at most, in one run of a site. */
const MAX_DETAIL_PAGES = 40;

/** What the model reads out of a page's text. */
export const pageJobsSchema = z.object({
  jobs: z
    .array(
      z.object({
        title: z.string(),
        url: z.string().describe("The job's own address, as in the page; empty if the page has none."),
        company: z.string(),
        location: z.string(),
        remote: z.boolean().nullable(),
        employmentType: z.enum(["full-time", "part-time", "contract", "internship", "unknown"]),
        description: z.string().describe("What the page says about the job, shortened."),
      }),
    )
    .max(100),
});
export type PageJobs = z.infer<typeof pageJobsSchema>;

/** Reads jobs from a page's text with the language model. */
export type TextReader = (text: string, url: string) => Promise<SiteJob[]>;

export type RecipeRun = { jobs: SiteJob[]; pagesRead: number; error: string | null; /** For the learner's feedback: what each step saw. */ trace: string[] };

/** Jobs from a page's model-read text, as SiteJobs. */
export function jobsFromRead(read: PageJobs, base: string, fallbackCompany = ""): SiteJob[] {
  return read.jobs.flatMap((job): SiteJob[] => {
    const title = job.title.trim();
    if (!title) return [];
    const url = absolute(job.url, base) || base;
    return [
      {
        title,
        url,
        company: job.company.trim() || fallbackCompany,
        place: job.location.trim(),
        remote: job.remote,
        salary: "",
        employmentType: job.employmentType !== "unknown" ? job.employmentType : detectEmploymentType(title, job.description),
        postedAt: null,
        description: job.description.trim(),
        // By what the job is, not by the address the model gave this time: the same job read twice stays one.
        externalId: `${new URL(base).host}:${titleKey(title)}:${cityKey(job.location)}`,
      },
    ];
  });
}

/**
 * Runs a recipe: reads its listing pages (one that fails past the first just
 * ends the list), takes each strategy's jobs from them, and reads a few of
 * the jobs' own pages for their text. Never throws for a site's own trouble;
 * says it in `error`. A cancelled run throws.
 */
export async function runRecipe(
  recipe: SiteRecipe,
  { fetch, read, maxDetail = MAX_DETAIL_PAGES, signal }: { fetch: Fetcher; read?: TextReader; maxDetail?: number; signal?: AbortSignal },
): Promise<RecipeRun> {
  const jobs = new Map<string, SiteJob>();
  const trace: string[] = [];
  let pagesRead = 0;
  let detailsLeft = maxDetail;
  const add = (job: SiteJob) => void (jobs.has(job.externalId) || jobs.set(job.externalId, job));

  const pages = listingPages(recipe);
  for (const [index, address] of pages.entries()) {
    signal?.throwIfAborted();
    const result = await fetch(address, signal);
    if (!result.ok) {
      trace.push(`${address}: ${result.error}`);
      if (index === 0) return { jobs: [], pagesRead, error: result.error, trace };
      break;
    }
    pagesRead++;
    const { page } = result;
    let found = 0;
    if (recipe.strategy === "llm-extract") {
      if (!read) return { jobs: [], pagesRead, error: "No language model is available to read this site.", trace };
      try {
        for (const job of await read(page.text, page.url)) {
          add(job);
          found++;
        }
      } catch (error) {
        if (error instanceof LlmError && error.kind === "budget") {
          trace.push("The run's language-model limit was reached.");
          break;
        }
        throw error;
      }
    } else if (!page.html) {
      return { jobs: [...jobs.values()], pagesRead, error: "This site's pages came back as text only, which only the model strategy can read.", trace };
    } else if (recipe.strategy === "jsonld-page") {
      for (const job of jobsFromJsonLd(page.html, page.url)) {
        add(job);
        found++;
      }
    } else if (recipe.strategy === "jsonld-linked") {
      for (const link of jobLinks(page.html, page.url, recipe.linkPattern)) {
        if (detailsLeft <= 0) break;
        detailsLeft--;
        signal?.throwIfAborted();
        const detail = await fetch(link, signal);
        if (!detail.ok || !detail.page.html) continue;
        for (const job of jobsFromJsonLd(detail.page.html, detail.page.url).slice(0, 1)) {
          add({ ...job, url: job.url === detail.page.url ? link : job.url });
          found++;
        }
      }
    } else {
      const listed = jobsFromList(page.html, page.url, recipe);
      for (const job of listed) {
        let withText = job;
        if (!job.description && recipe.detailSelector && detailsLeft > 0) {
          detailsLeft--;
          const detail = await fetch(job.url, signal);
          if (detail.ok && detail.page.html) withText = { ...job, description: detailText(detail.page.html, recipe.detailSelector) };
        }
        add(withText);
        found++;
      }
    }
    trace.push(`${address}: ${found} ${found === 1 ? "job" : "jobs"}`);
    if (found === 0 && index > 0) break;
  }
  return { jobs: [...jobs.values()], pagesRead, error: jobs.size === 0 ? "No jobs were found on its pages." : null, trace };
}
